import { randomUUID } from 'node:crypto';
import { readFileSync, watch, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { request } from 'node:https';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { localCommands, removeSteps, runSteps } from '@koala/provision';
import { memoryReporter, type ContainerContext } from '@koala/provision/testing';
import { nodeProcesses } from '@koala/engine-core/node-processes';
import { portToHandOn } from '@koala/engine-core/testing/ports';
import { until } from '@koala/engine-core/until';
import { instanceRouteFiles } from './instances/lib/instance-routes.js';
import { openRoutesOf } from './open-routes.js';
import { rootCaddy, rootCaddyFolder, type RootCaddy } from './platform/testing/edge-caddy.js';

const REPO = resolve(import.meta.dirname, '../../..');
const LOOPBACK = '127.0.0.1';
const MESH_IP = '100.64.0.7';
const APP_DOMAIN = 'koala.localhost';
const MESH_DOMAIN = 'mesh.localhost';
const INGRESS_DOMAIN = 'apps.localhost';
const INSTANCE_HOST = `luno.${INGRESS_DOMAIN}`;
const NESTED_HOST = `books.${INSTANCE_HOST}`;
const TOKEN = 'k7Qp2xV9';
const LONG = 'Zm9vYmFyYmF6cXV4LWxvbmctZW5vdWdo';
const IDS: ReadonlySet<string> = new Set(['id', 'file', 'projectId', 'personId', 'inviteId', 'clientId', 'deploymentId', 'app', 'spaceId', 'installId']);

const ctx: ContainerContext = { commands: localCommands(process.env) };
let upstream: Server | undefined;
let caddy: RootCaddy | undefined;
let rootCa = '';
let logs = '';

interface Written {
  ts: number; status: number; size: number; duration: number; user_agent: string; path: string;
  request: Record<string, unknown> & { method: string; host: string; client_ip: string };
}

const swapped = (caddyfile: string, from: string, to: string): string => {
  if (!caddyfile.includes(from)) throw new Error(`root's Caddyfile no longer says "${from}"`);
  return caddyfile.replace(from, to);
};

const inCaddy = async (file: string): Promise<string> => {
  const read = await nodeProcesses.run({ command: 'docker', args: ['exec', caddy!.container.place.name, 'cat', `/var/log/caddy/${file}`] });
  if (read.code !== 0) throw new Error(`Caddy keeps no ${file}: ${read.stderr.trim()}`);
  return read.stdout;
};

const untilLogged = (file: string, holds: (log: string) => boolean): Promise<string> => until(`${file} to hold what was asked`, (listener) => {
  const watcher = watch(logs, () => { listener.change(undefined); });
  watcher.on('error', (err) => { listener.broke(err.message); });
  listener.change(undefined);
  return watcher;
}, async () => {
  const log = await inCaddy(file);
  return holds(log) ? { done: log } : { waiting: 'not there yet' };
});

function asked(host: string, path: string, headers: Record<string, string> = {}): Promise<number> {
  return new Promise((done, failed) => {
    const sent = request({ host: LOOPBACK, port: caddy!.https, servername: host, ca: rootCa, method: 'GET', path, headers: { host, ...headers } }, (answer) => {
      answer.resume();
      answer.on('end', () => { done(answer.statusCode ?? 0); });
    });
    sent.on('error', failed);
    sent.end();
  });
}

async function written(agent: string): Promise<{ entry: Written; line: string }> {
  const lineOf = (log: string): string | undefined => log.split('\n').find((line) => line.includes(`"${agent}"`) && line.endsWith('}'));
  const line = lineOf(await untilLogged('access.log', (log) => lineOf(log) !== undefined))!;
  return { entry: JSON.parse(line) as Written, line };
}

async function loggedPath(host: string, path: string): Promise<string> {
  const agent = `path-${randomUUID()}`;
  await asked(host, path, { 'user-agent': agent });
  return (await written(agent)).entry.path;
}

beforeAll(async () => {
  upstream = createServer((_req, res) => { res.setHeader('set-cookie', `sid=${TOKEN}`); res.end('hello'); });
  await new Promise<void>((done) => upstream!.listen(0, LOOPBACK, done));
  const here = `${LOOPBACK}:${(upstream.address() as AddressInfo).port}`;
  const folder = rootCaddyFolder('access');
  logs = join(folder, 'log');
  const routes = instanceRouteFiles({ name: 'luno', meshIp: MESH_IP, nested: true }, INGRESS_DOMAIN);
  writeFileSync(join(folder, 'instances', 'luno.caddy'), routes.handles.replaceAll(new RegExp(`${MESH_IP}:\\d+`, 'g'), here));
  writeFileSync(join(folder, 'instance-sites', 'luno.caddy'), routes.site!.replaceAll(new RegExp(`${MESH_IP}:\\d+`, 'g'), here));
  const nobody = `${LOOPBACK}:${await portToHandOn()}`;
  const caddyfile = swapped(swapped(readFileSync(join(REPO, 'Caddyfile'), 'utf8'), 'reverse_proxy 127.0.0.1:3001 {', `reverse_proxy ${here} {`), 'reverse_proxy 127.0.0.1:8080 {', `reverse_proxy ${nobody} {`);
  caddy = rootCaddy(caddyfile, folder, { APP_DOMAIN, MESH_DOMAIN, INGRESS_DOMAIN, ACME_EMAIL: 'admin@example.com' },
    { https: await portToHandOn(), http: await portToHandOn(), metrics: await portToHandOn() });
  await runSteps([caddy.step], ctx, memoryReporter());
  rootCa = await caddy.rootCertificate();
  await caddy.certificatesHeldFor([APP_DOMAIN, MESH_DOMAIN, INSTANCE_HOST, NESTED_HOST]);
});

afterAll(async () => {
  if (caddy) await removeSteps([caddy.step], ctx, memoryReporter());
  await new Promise((done) => (upstream ? upstream.close(done) : done(undefined)));
});

describe('root\'s web access log, written by root\'s own Caddy', () => {
  it.each([
    ['root itself', APP_DOMAIN, 200],
    ['the mesh', MESH_DOMAIN, 502],
    ['a person\'s Koala', INSTANCE_HOST, 200],
    ['an app under a nested address', NESTED_HOST, 200],
    ['a name nobody has', `nobody.${INGRESS_DOMAIN}`, 404],
  ])('says who asked %s for what, when and how it ended', async (_who, host, status) => {
    const agent = `agent-${randomUUID()}`;
    expect(await asked(host, '/some/page', { 'user-agent': agent })).toBe(status);
    const { entry } = await written(agent);
    expect(entry).toMatchObject({ status, user_agent: agent, path: '/some/page', request: { method: 'GET', host, client_ip: LOOPBACK } });
    expect(entry.size).toBe(status === 200 ? 5 : 0);
    expect(entry.duration).toBeGreaterThan(0);
    expect(Math.abs(Date.now() / 1000 - entry.ts)).toBeLessThan(3600);
  });

  it('holds no query, no header but the browser\'s name, no cookie and no answer\'s header', async () => {
    const agent = `agent-${randomUUID()}`;
    await asked(APP_DOMAIN, `/api/auth/oidc/callback?code=${TOKEN}&state=${TOKEN}`, { 'user-agent': agent, authorization: `Bearer ${TOKEN}`, cookie: `sid=${TOKEN}`, referer: `https://${APP_DOMAIN}/?t=${TOKEN}`, 'x-api-key': TOKEN });
    const { entry, line } = await written(agent);
    expect(entry.path).toBe('/api/auth/oidc/callback');
    expect(line).not.toContain(TOKEN);
    expect(entry.request).not.toHaveProperty('headers');
    expect(entry.request).not.toHaveProperty('uri');
    expect(entry).not.toHaveProperty('resp_headers');
  });

  const credentialRoutes = (['root', 'instance'] as const).flatMap((role) => openRoutesOf(role).flatMap(({ mount, routes }) => routes
    .filter((route): route is string => typeof route === 'string')
    .map((route) => ({ host: role === 'root' ? APP_DOMAIN : INSTANCE_HOST, route: `/api${mount === '/' ? '' : mount}${route}` }))))
    .filter(({ route }) => [...route.matchAll(/:(\w+)/g)].some((param) => !IDS.has(param[1]!)));

  it('knows the routes anyone may open whose path is itself the credential', () => {
    expect(credentialRoutes.map(({ route }) => route).sort()).toEqual(['/api/people/invitation/:code', '/api/share/:token']);
  });

  it.each(credentialRoutes)('puts a fixed mark in place of the credential in $route', async ({ host, route }) => {
    expect(await loggedPath(host, route.replace(/:\w+/g, TOKEN))).toBe(route.replace(/:\w+/g, 'REDACTED'));
  });

  it.each([
    ['a sign-in for an app under way at root', APP_DOMAIN, `/oidc/interaction/${TOKEN}`, '/oidc/interaction/REDACTED'],
    ['the same share, its route written in capitals', INSTANCE_HOST, `/API/Share/${TOKEN}`, '/API/Share/REDACTED'],
    ['a Nextcloud share link', NESTED_HOST, `/index.php/s/${TOKEN}/download`, '/index.php/s/REDACTED/download'],
    ['an Audiobookshelf share link', NESTED_HOST, `/audiobookshelf/share/${TOKEN}`, '/audiobookshelf/share/REDACTED'],
    ['a Nextcloud password reset', NESTED_HOST, `/lostpassword/reset/form/${TOKEN}/ann`, '/lostpassword/reset/form/REDACTED/ann'],
    ['any long run of letters and digits', NESTED_HOST, `/whatever/${LONG}/end`, '/whatever/REDACTED/end'],
    ['a share link written in escapes', NESTED_HOST, `/%73hare/${TOKEN}`, '/share/REDACTED'],
    ['a signed token', NESTED_HOST, `/x/${LONG}.${LONG}.${LONG}`, '/x/REDACTED.REDACTED.REDACTED'],
    ['a machine registering on the mesh', MESH_DOMAIN, `/register/${LONG}`, '/register/REDACTED'],
  ])('masks %s', async (_what, host, path, said) => {
    expect(await loggedPath(host, path)).toBe(said);
  });

  it('leaves none of them in Caddy\'s own log either, when what root sends a request on to does not answer', async () => {
    const agent = `agent-${randomUUID()}`;
    expect(await asked(MESH_DOMAIN, `/share/${TOKEN}?key=${TOKEN}`, { 'user-agent': agent, 'x-api-key': TOKEN })).toBe(502);
    const log = await untilLogged('caddy.log', (said) => /http\.log\.error.*\/share\/.*\n/.test(said));
    expect(log).toContain('"/share/REDACTED?REDACTED"');
    expect(log).not.toContain(TOKEN);
  });

  it('is root\'s alone to read, rotated and kept 30 days', async () => {
    const mode = await nodeProcesses.run({ command: 'docker', args: ['exec', caddy!.container.place.name, 'stat', '-c', '%a %u', '/var/log/caddy/access.log'] });
    expect(mode.stdout.trim()).toBe('600 0');
    const config = await nodeProcesses.run({ command: 'docker', args: ['exec', caddy!.container.place.name, 'caddy', 'adapt', '--config', '/etc/caddy/Caddyfile'] });
    const writers = Object.values((JSON.parse(config.stdout) as { logging: { logs: Record<string, { writer?: Record<string, unknown> }> } }).logging.logs).map((log) => log.writer).filter((writer) => writer?.['filename'] === '/var/log/caddy/access.log');
    expect(writers.length).toBeGreaterThan(0);
    for (const writer of writers) expect(writer).toMatchObject({ roll_keep_days: 30, roll_size_mb: 10, roll_keep: 1000 });
  });
});
