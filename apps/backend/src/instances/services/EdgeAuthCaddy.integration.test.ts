import http from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseAllDocuments } from 'yaml';
import { portToHandOn } from '@koala/engine-core/testing/ports';
import { localCommands, removeSteps, runSteps } from '@koala/provision';
import { containerProvider, memoryReporter, throwawayLabel, type ContainerContext } from '@koala/provision/testing';
import { caddyStep } from '@koala/environments/caddy';
import { EDGE_TEST_IMAGE } from '../../platform/testing/edge-caddy.js';
import { generateKey, principalOf, type DeploymentMetadata } from '../../platform/index.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { ACCOUNT_APP, saveAccountApp } from '../../infrastructure/testing/account-app.js';
import { edgeSite, localHost } from '../lib/edge-addresses.js';
import { edgeOwner, edgeClaims, signInOwnerSession } from '../testing/edge-people.js';
import { EdgeAuthService } from './EdgeAuthService.js';
import { adminEdge } from './InstanceAddresses.js';
import { localKube } from '../../infrastructure/testing/cluster-access.js';
import { edgeAuthRouter } from '../routes/edge-auth.js';

const REPO = resolve(import.meta.dirname, '../../../../..');

const owner = edgeOwner;
const claims = edgeClaims;

async function chartEdgeCaddyfile(httpPort: number, adminPort: number, localPort: number): Promise<string> {
  const rendered = await localKube.renderChart([
    'luno', join(REPO, 'charts/instance'),
    '--set', 'instance.id=i',
    '--set', 'instance.ownerId=o',
    '--set', 'instance.rootUrl=https://app.example.com',
    '--set', 'instance.rootPublicKeys=PEM',
    '--set', 'instance.registrationCode=c',
    '--set', 'publicUrl=https://luno.example.com',
    '--set', 'storage.total=1Gi',
  ]);
  const edge = parseAllDocuments(rendered)
    .map((doc) => doc.toJSON() as { kind?: string; metadata?: { name?: string }; data?: Record<string, string> })
    .find((doc) => doc.kind === 'ConfigMap' && doc.metadata?.name === 'luno-edge');
  return edge!.data!.Caddyfile!
    .replace('admin localhost:2019', `admin 127.0.0.1:${adminPort}`)
    .replace('http_port 8080', `http_port ${httpPort}`)
    .replace(':8080 {', `:${httpPort} {`)
    .replace(':8000 {', `:${localPort} {`);
}

let edgePort = 0;
let localPort = 0;
let adminPort = 0;
let edgeFolder = '';
let authPort = 0;
let upstreamPort = 0;
let authServer: http.Server | undefined;
let upstreamServer: http.Server | undefined;
let caddyRun: ReturnType<typeof caddyStep> | undefined;
const ctx: ContainerContext = { commands: localCommands(process.env) };
const upstreamCalls: Array<{ url: string; headers: http.IncomingHttpHeaders }> = [];

const askEdge = (host: string, path: string, headers: Record<string, string> = {}, port = edgePort): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> =>
  new Promise((done, failed) => {
    const req = http.request(`http://127.0.0.1:${port}${path}`, { headers: { Host: host, ...headers } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => { body += chunk; });
      res.on('end', () => done({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', failed);
    req.end();
  });

const openedLive = (host: string, path: string, headers: Record<string, string> = {}): Promise<{ status: number; said: string }> =>
  new Promise((done, failed) => {
    const req = http.request(`http://127.0.0.1:${edgePort}${path}`, {
      headers: { Host: host, Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', ...headers },
    }, (res) => { res.resume(); done({ status: res.statusCode ?? 0, said: '' }); });
    req.on('upgrade', (res, socket, head) => {
      const hello = (chunk: Buffer): void => { socket.destroy(); done({ status: res.statusCode ?? 0, said: chunk.toString('utf8') }); };
      if (head.length > 0) hello(head);
      else socket.once('data', hello);
    });
    req.on('error', failed);
    req.end();
  });

beforeAll(async () => {
  const sessionSecret = generateKey();
  const dataKey = generateKey();
  const db = memoryDatabase();
  const ownerPrincipal = principalOf(owner, claims);

  const privateDep: DeploymentMetadata = {
    id: 'dep-erp',
    name: 'erp',
    appType: 'odoo-project',
    strategy: 'helm',
    clusterId: 'c1',
    namespace: 'erp-111111',
    ownerId: owner.id,
    status: 'running',
    isExposedPublicly: true,
    publicAccess: 'private',
    publicHostname: 'erp-luno.koala.dev',
    publicExposureUrl: 'https://erp-luno.koala.dev',
  };
  const publicDep: DeploymentMetadata = {
    id: 'dep-site',
    name: 'site',
    appType: 'wordpress',
    strategy: 'native',
    clusterId: 'c1',
    namespace: 'site-222222',
    ownerId: owner.id,
    status: 'running',
    isExposedPublicly: true,
    publicAccess: 'public',
    publicHostname: 'site-luno.koala.dev',
    publicExposureUrl: 'https://site-luno.koala.dev',
  };
  const localDep: DeploymentMetadata = {
    id: 'dep-chat',
    name: 'chat',
    appType: 'openwebui',
    strategy: 'native',
    clusterId: 'c1',
    namespace: 'chat-333333',
    ownerId: owner.id,
    status: 'running',
    isExposedPublicly: false,
    isExposedLocally: true,
    publicAccess: 'private',
    localExposureUrl: `http://chat.localhost:${localPort}`,
  };
  await saveAccountApp(db);
  await db.infrastructure.saveDeployment({ ...publicDep, id: 'dep-music', name: 'Music', appType: ACCOUNT_APP, namespace: 'music-444444', publicHostname: 'music-luno.koala.dev', publicExposureUrl: 'https://music-luno.koala.dev' });
  await db.accounts.saveUser(owner);
  await db.infrastructure.saveDeployment(privateDep);
  await db.infrastructure.saveDeployment(publicDep);
  await db.infrastructure.saveDeployment(localDep);

  await signInOwnerSession(db, 'sid-live', owner, ownerPrincipal);


  const edgeAuth = new EdgeAuthService({
    db,
    sessionSecret,
    dataKey,
    publicUrl: 'https://luno.koala.dev',
    claims,
    handOver: async (deploymentId, person) => ({ set: { token: `session of ${person.email} in ${deploymentId}` }, clear: [] }),
    appTokens: { checkAppToken: async (token, deploymentId) => {
      if ((token === 'valid-app-jwt' && deploymentId === privateDep.id) || (token === 'valid-local-jwt' && deploymentId === localDep.id)) {
        return {
          clientId: 'client-1',
          deploymentId,
          ownerId: owner.id,
          email: owner.email,
          name: 'Alice',
          claims: ownerPrincipal.claims,
          issuedAtMs: Date.now() - 1000,
        };
      }
      return 'bad token';
    } },
  });

  const authApp = express();
  authApp.use('/api/edge', edgeAuthRouter({
    edgeAuth,
    sessions: { handle: (_req, _res, next) => next() },
    auth: {
      sessionOf: async () => ({ user: owner, principal: ownerPrincipal, sessionId: 'sid-live', sessionAt: Date.now() }),
    },
  }));
  authServer = http.createServer(authApp);
  authServer.on('upgrade', (_req, socket) => { socket.destroy(); });
  await new Promise<void>((done) => authServer!.listen(0, '127.0.0.1', done));
  authPort = (authServer.address() as AddressInfo).port;

  upstreamServer = http.createServer((req, res) => {
    upstreamCalls.push({ url: req.url ?? '', headers: req.headers });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ url: req.url, headers: req.headers }));
  });
  upstreamServer.on('upgrade', (req, socket) => {
    upstreamCalls.push({ url: req.url ?? '', headers: req.headers });
    socket.on('error', () => undefined);
    socket.on('end', () => { socket.destroy(); });
    socket.resume();
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\nlive');
  });
  await new Promise<void>((done) => upstreamServer!.listen(0, '127.0.0.1', done));
  upstreamPort = (upstreamServer.address() as AddressInfo).port;

  edgePort = await portToHandOn();
  adminPort = await portToHandOn();
  localPort = await portToHandOn();
  localDep.localExposureUrl = `http://chat.localhost:${localPort}`;
  await db.infrastructure.saveDeployment(localDep);

  const folder = mkdtempSync(join(tmpdir(), 'koala-edge-auth-caddy-'));
  edgeFolder = folder;
  const sites = join(folder, 'apps');
  mkdirSync(sites);
  chmodSync(folder, 0o755);
  chmodSync(sites, 0o755);
  writeFileSync(join(folder, 'Caddyfile'), await chartEdgeCaddyfile(edgePort, adminPort, localPort));
  writeFileSync(
    join(sites, 'erp.public.caddy'),
    edgeSite([`erp-luno.koala.dev:${edgePort}`], `127.0.0.1:${upstreamPort}`, 'https', { auth: 'private', authBackend: `127.0.0.1:${authPort}` }),
  );
  writeFileSync(
    join(sites, 'site.public.caddy'),
    edgeSite([`site-luno.koala.dev:${edgePort}`], `127.0.0.1:${upstreamPort}`, 'https', { auth: 'public' }),
  );
  writeFileSync(
    join(sites, 'music.public.caddy'),
    edgeSite([`music-luno.koala.dev:${edgePort}`], `127.0.0.1:${upstreamPort}`, 'https', { auth: 'public', authBackend: `127.0.0.1:${authPort}`, signsIn: true }),
  );
  writeFileSync(
    join(sites, 'chat.local.caddy'),
    edgeSite([localHost('chat', localPort)], `127.0.0.1:${upstreamPort}`, 'http', { auth: 'private', authBackend: `127.0.0.1:${authPort}` }),
  );

  const container = containerProvider({
    name: `koala-edge-auth-${randomUUID().slice(0, 8)}`,
    image: EDGE_TEST_IMAGE,
    run: [
      ...throwawayLabel(),
      '--network', 'host',
      '-v', `${join(folder, 'Caddyfile')}:/etc/caddy/Caddyfile:ro`,
      '-v', `${sites}:/app/apps/backend/data/caddy/apps:ro`,
    ],
    command: ['caddy', 'run', '--config', '/etc/caddy/Caddyfile'],
    publish: [],
  });
  caddyRun = caddyStep(container, () => ({ url: `http://127.0.0.1:${adminPort}` }));
  await runSteps([caddyRun], ctx, memoryReporter());
}, 60_000);

afterAll(async () => {
  if (caddyRun) await removeSteps([caddyRun], ctx, memoryReporter());
  if (authServer) await new Promise<void>((done) => authServer!.close(() => done()));
  if (upstreamServer) await new Promise<void>((done) => upstreamServer!.close(() => done()));
}, 60_000);

describe('real instance edge Caddy enforcing Edge Identity', () => {
  it('lets anyone open a public app Koala makes accounts in, and hands a session to whoever asks to sign in with Koala there', async () => {
    upstreamCalls.length = 0;
    expect((await askEdge('music-luno.koala.dev', '/app/', { Accept: 'text/html' })).status).toBe(200);
    expect(upstreamCalls.map((call) => call.url)).toEqual(['/app/']);

    const again = await askEdge('music-luno.koala.dev', '/.koala/auth/start?path=%2Fapp%2F');
    expect([again.status, again.headers.location]).toEqual([302, 'https://luno.koala.dev/api/edge/start?host=music-luno.koala.dev&path=%2Fapp%2F']);
    const start = new URL(String(again.headers.location));
    const handoff = await fetch(`http://127.0.0.1:${authPort}${start.pathname}${start.search}`, { redirect: 'manual' });
    const callback = new URL(handoff.headers.get('location') ?? '');
    const page = await askEdge('music-luno.koala.dev', `${callback.pathname}${callback.search}`);
    expect(page.status).toBe(200);
    expect(page.headers['content-security-policy']).toMatch(/script-src 'nonce-/);
    expect(page.body).toContain('session of alice@example.com in dep-music');
    expect(upstreamCalls.map((call) => call.url)).toEqual(['/app/']);
  });

  it('opens an app\'s live connection for someone who may use it, as them, and refuses it to anyone else before the app hears of it', async () => {
    upstreamCalls.length = 0;
    expect(await openedLive('erp-luno.koala.dev', '/websocket')).toEqual({ status: 401, said: '' });
    expect(await openedLive('erp-luno.koala.dev', '/websocket', { Authorization: 'Bearer nobody' })).toEqual({ status: 401, said: '' });
    expect(upstreamCalls).toHaveLength(0);

    expect(await openedLive('erp-luno.koala.dev', '/websocket', { Authorization: 'Bearer valid-app-jwt', 'X-Koala-Email': 'attacker@evil.example' })).toEqual({ status: 101, said: 'live' });
    expect(upstreamCalls).toEqual([{ url: '/websocket', headers: expect.objectContaining({ upgrade: 'websocket', 'x-koala-email': 'alice@example.com' }) as unknown }]);
  });

  it('ends every live connection open now when asked, though nothing about its sites changed, and opens the next one', async () => {
    const edge = adminEdge({ name: 'luno', localPort, sites: join(edgeFolder, 'apps'), adminUrl: `http://127.0.0.1:${adminPort}`, caddyfile: join(edgeFolder, 'Caddyfile') }, () => undefined);
    await edge.reload();
    const live = await new Promise<Socket>((done, failed) => {
      const req = http.request(`http://127.0.0.1:${edgePort}/websocket`, { headers: { Host: 'erp-luno.koala.dev', Connection: 'Upgrade', Upgrade: 'websocket', Authorization: 'Bearer valid-app-jwt' } }, (res) => { failed(new Error(`the edge answered ${res.statusCode}`)); });
      req.on('upgrade', (_res, socket) => { done(socket as Socket); });
      req.on('error', failed);
      req.end();
    });
    const ended = new Promise<string>((done) => { live.on('close', () => { done('ended'); }); live.on('error', () => undefined); live.resume(); });
    await edge.endLive();
    expect(await ended).toBe('ended');
    expect(await openedLive('erp-luno.koala.dev', '/websocket', { Authorization: 'Bearer valid-app-jwt' })).toEqual({ status: 101, said: 'live' });
  });

  it('blocks unauthenticated API and browser requests, completes /.koala/auth/callback, strips spoofed headers, and forwards verified identity', async () => {
    upstreamCalls.length = 0;

    const deniedApi = await askEdge('erp-luno.koala.dev', '/jsonrpc', {
      Accept: 'application/json',
      'X-Koala-Email': 'attacker@evil.example',
      'X-Koala-Edge-Token': 'edge-shared-token-123',
    });
    expect(deniedApi.status).toBe(401);
    expect(deniedApi.headers['www-authenticate']).toBe('Bearer');
    expect(upstreamCalls).toHaveLength(0);

    const deniedBrowser = await askEdge('erp-luno.koala.dev', '/web?db=main', { Accept: 'text/html' });
    expect(deniedBrowser.status).toBe(302);
    expect(String(deniedBrowser.headers.location ?? '')).toMatch(/^https:\/\/luno\.koala\.dev\/api\/edge\/start\?/);
    expect(upstreamCalls).toHaveLength(0);

    const startUrl = new URL(String(deniedBrowser.headers.location));
    const handoffRes = await fetch(`http://127.0.0.1:${authPort}${startUrl.pathname}${startUrl.search}`, { redirect: 'manual' });
    expect(handoffRes.status).toBe(302);
    const cbUrl = new URL(handoffRes.headers.get('location') ?? '');
    expect(cbUrl.pathname).toBe('/.koala/auth/callback');

    const cbRes = await askEdge('erp-luno.koala.dev', `${cbUrl.pathname}${cbUrl.search}`);
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.location).toBe('/web?db=main');
    const setCookie = (Array.isArray(cbRes.headers['set-cookie']) ? cbRes.headers['set-cookie'][0] : cbRes.headers['set-cookie']) ?? '';
    expect(setCookie.startsWith('__Host-koala_edge=')).toBe(true);
    const cookiePair = setCookie.split(';')[0]!;

    const authedBrowser = await askEdge('erp-luno.koala.dev', '/web?db=main', {
      Accept: 'text/html',
      Cookie: cookiePair,
      'X-Koala-Email': 'spoofed@evil.example',
      'X-Koala-Edge-Token': 'spoofed-token',
    });
    expect(authedBrowser.status).toBe(200);
    const seenBrowser = JSON.parse(authedBrowser.body) as { headers: Record<string, string> };
    expect(seenBrowser.headers['x-koala-email']).toBe('alice@example.com');
    expect(seenBrowser.headers['x-koala-edge-token']).toBeUndefined();
    expect(seenBrowser.headers.host).toBe('erp-luno.koala.dev');

    const authedBearer = await askEdge('erp-luno.koala.dev', '/jsonrpc', {
      Accept: 'application/json',
      Authorization: 'Bearer valid-app-jwt',
      'X-Koala-Email': 'spoofed@evil.example',
    });
    expect(authedBearer.status).toBe(200);
    const seenBearer = JSON.parse(authedBearer.body) as { headers: Record<string, string> };
    expect(seenBearer.headers['x-koala-email']).toBe('alice@example.com');
    expect(seenBearer.headers['x-koala-edge-token']).toBeUndefined();
  });

  it('allows unauthenticated visitors on public opt-in apps while stripping spoofed identity headers', async () => {
    const res = await askEdge('site-luno.koala.dev', '/hello', {
      Accept: 'text/html',
      'X-Koala-Email': 'spoofed@evil.example',
      'X-Koala-Edge-Token': 'spoofed-token',
      'X-Koala-User': 'evil-id',
      'X-Forwarded-User': 'evil-user',
    });
    expect(res.status).toBe(200);
    const seen = JSON.parse(res.body) as { headers: Record<string, string> };
    expect(seen.headers['x-koala-email']).toBeUndefined();
    expect(seen.headers['x-koala-edge-token']).toBeUndefined();
    expect(seen.headers['x-koala-user']).toBeUndefined();
    expect(seen.headers['x-forwarded-user']).toBeUndefined();
    expect(seen.headers.host).toBe('site-luno.koala.dev');
  });

  const forged = {
    'X-Koala-Email': 'spoofed@evil.example',
    'X-Koala-Name': 'Mallory',
    'X-Koala-Admin': 'true',
    'x-koala-anything': 'forged',
  };
  const seenOn = async (host: string, headers: Record<string, string>, port?: number): Promise<Record<string, string>> => {
    const res = await askEdge(host, '/hello', { Accept: 'application/json', ...forged, ...headers }, port);
    expect(res.status).toBe(200);
    return (JSON.parse(res.body) as { headers: Record<string, string> }).headers;
  };
  const koalaHeaders = (seen: Record<string, string>): string[] => Object.keys(seen).filter((name) => name.startsWith('x-koala-'));

  it('strips every inbound X-Koala-* header on a private route, so only the forward-auth answer sets one', async () => {
    const seen = await seenOn('erp-luno.koala.dev', { Authorization: 'Bearer valid-app-jwt' });
    expect(seen['x-koala-email']).toBe('alice@example.com');
    expect(seen['x-koala-name']).toBe('Alice');
    expect(seen['x-koala-admin']).toBeUndefined();
    expect(seen['x-koala-anything']).toBeUndefined();
  });

  it('strips every inbound X-Koala-* header on a public route', async () => {
    expect(koalaHeaders(await seenOn('site-luno.koala.dev', {}))).toEqual([]);
  });

  it('gates a .localhost route behind forward_auth and strips every inbound X-Koala-* header', async () => {
    const denied = await askEdge(localHost('chat', localPort), '/hello', { Accept: 'application/json', ...forged }, localPort);
    expect(denied.status).toBe(401);
    const seen = await seenOn(localHost('chat', localPort), { Authorization: 'Bearer valid-local-jwt' }, localPort);
    expect(seen.host).toBe(localHost('chat', localPort));
    expect(seen['x-koala-email']).toBe('alice@example.com');
    expect(seen['x-koala-admin']).toBeUndefined();
    expect(seen['x-koala-anything']).toBeUndefined();
  });
});
