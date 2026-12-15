import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { failureOf } from '@koala/engine-core/failures';
import { http, HttpResponse, interceptHttp } from '@koala/engine-core/testing/http';
import { fakeCommands, type ContainerContext, type ContainerSpec } from '@koala/provision/testing';
import { runCaddyFolder, testCaddyPlace } from '../../testing/caddy-place.js';
import { scratch } from '../../testing/scratch.js';
import { checkoutKey, runFolder } from '../run.js';
import { adminFailureOf, caddy, caddyAnswers, caddyContainer, caddyGone, caddyPlaceOf, caddyStep, caddyWipe, ROOT_CADDY_FOLDERS } from './caddy.js';

const containers = vi.hoisted(() => ({ made: [] as ContainerSpec[], started: [] as Array<{ name: string; unanswered: string | undefined }>, removed: [] as string[], label: ['--label', 'koala.throwaway-of=this-run'] }));

vi.mock('@koala/provision/testing', async (importOriginal) => ({
  ...await importOriginal<typeof import('@koala/provision/testing')>(),
  throwawayLabel: () => containers.label,
  containerProvider: (spec: ContainerSpec) => {
    containers.made.push(spec);
    return {
      name: spec.name,
      published: () => 0,
      running: async () => ({ done: true }),
      start: async (_ctx: ContainerContext, _progress: unknown, unanswered?: string) => { containers.started.push({ name: spec.name, unanswered }); },
      ended: async () => undefined,
    };
  },
  containersOn: () => ({ remove: async (name: string) => { containers.removed.push(name); } }),
}));

const longSocket = join('/tmp', 'x'.repeat(100), 'admin', 'admin.sock');

describe('where root\'s Caddy is placed', () => {
  it('is taken by its keys alone', () => {
    const place = testCaddyPlace('/tmp/short');
    expect(caddyPlaceOf(place)).toEqual(place);
  });

  it('is refused when a key is missing, naming every key a place needs and the ones it lacks', () => {
    const { tls: _tls, args: _args, ...partial } = testCaddyPlace('/tmp/short');
    expect(() => caddyPlaceOf(partial)).toThrow(/^a Caddy container is placed by its image, name, folder, caddyfile, tls, env, args; .+ lacks tls, args$/);
  });

  it('is refused, by whoever builds the container, when its admin socket could not be dialled from here, saying how long the path is and what to do', () => {
    const place = testCaddyPlace(join('/tmp', 'x'.repeat(100)));
    expect(() => caddyContainer(place)).toThrow(`Caddy's admin socket would be ${longSocket}, which is ${longSocket.length} bytes, and a unix socket's path holds at most 107; the test folder root (TMPDIR) is too long for a unix socket, so run the tests with a shorter TMPDIR`);
  });

  it('is refused at once, naming the test folder root, when a run\'s TMPDIR is too long for the socket under it', () => {
    const tmp = runFolder({ root: join('/tmp', 'x'.repeat(60), 'koala-tests'), checkout: '/a/checkout', pid: 123456, started: '' });
    const place = testCaddyPlace(runCaddyFolder('caddy', { TMPDIR: tmp }));
    expect(() => caddyContainer(place)).toThrow(/the test folder root \(TMPDIR\) is too long for a unix socket/);
  });

  it('is built, under the default TMPDIR, in the run\'s own folder with a socket path well under the limit', () => {
    const tmp = runFolder({ root: '/tmp/koala-tests', checkout: '/a/checkout', pid: 1234567, started: '' });
    expect(tmp).toContain(checkoutKey('/a/checkout'));
    const place = testCaddyPlace(runCaddyFolder('compose-17f325f4', { TMPDIR: tmp }));
    expect(place.folder.startsWith(`${tmp}/`)).toBe(true);
    expect(Buffer.byteLength(join(place.folder, 'admin', 'admin.sock'))).toBeLessThan(80);
    expect(caddyContainer(place).admin()).toEqual({ socket: join(place.folder, 'admin', 'admin.sock') });
  });

  it('is built when its admin socket path fits', () => {
    expect(caddyContainer(testCaddyPlace('/tmp/short')).admin()).toEqual({ socket: '/tmp/short/admin/admin.sock' });
  });
});

describe('what Caddy\'s admin answers ask of a wait', () => {
  const socket = '/tmp/koala/admin/admin.sock';
  const thrown = (code: string, syscall = 'connect') => Object.assign(new Error(`${syscall} ${code} ${socket}`), { code, syscall, address: socket });

  it.each(['ENAMETOOLONG', 'EACCES', 'EPERM', 'ENOTDIR', 'EINVAL'])('ends a wait for good on %s, saying where and why, since no waiting changes it', (code) => {
    const failure = failureOf(adminFailureOf(thrown(code), { socket })!);
    expect(failure.kind).toBe('final');
    expect(failure.reason).toContain(socket);
    expect(failure.reason).toContain(code);
  });

  it.each(['ENOENT', 'ECONNREFUSED'])('leaves %s to the wait, which is how a Caddy that is starting looks, and which ends when its container ends', (code) => {
    expect(adminFailureOf(thrown(code), { socket })).toBeUndefined();
    expect(failureOf(thrown(code)).kind).toBe('temporary');
  });

  it('ends a wait for good, without dialling, on a socket path too long to dial, which the kernel would cut short and so look for something else', async () => {
    const failure = failureOf(await caddyAnswers({ socket: longSocket })().then(() => undefined, (err: unknown) => err));
    expect(failure.kind).toBe('final');
    expect(failure.reason).toContain(longSocket);
  });
});

const { folder } = scratch('koala-caddy-', {});
const quiet = { line: () => undefined };

const ctx: ContainerContext = { commands: fakeCommands(() => undefined) };

async function placed() {
  const at = await folder();
  const caddyfile = join(at, 'Caddyfile.source');
  await writeFile(caddyfile, '{\n  admin unix//run/caddy-admin/admin.sock|0660\n}\n');
  return testCaddyPlace(join(at, 'caddy'), { caddyfile, tls: 'tls internal\n', env: { INGRESS_DOMAIN: 'people.test' } });
}

describe('root\'s Caddy in a container of a test run\'s own', () => {
  it('is started with its config and certificate laid out in its folder and every folder mounted where Caddy reads it', async () => {
    const place = await placed();
    await caddyContainer(place).start(ctx, quiet);
    for (const inner of ROOT_CADDY_FOLDERS) expect(existsSync(join(place.folder, inner))).toBe(true);
    expect(readFileSync(join(place.folder, 'Caddyfile'), 'utf8')).toBe(readFileSync(place.caddyfile, 'utf8'));
    expect(readFileSync(join(place.folder, 'tls', 'koala.caddy'), 'utf8')).toBe('tls internal\n');
    const spec = containers.made.find((made) => made.name === place.name);
    expect(spec?.image).toBe(place.image);
    expect(spec?.run.slice(0, 2)).toEqual(containers.label);
    expect(spec?.run).toEqual(expect.arrayContaining(['-e', 'INGRESS_DOMAIN=people.test', '--network', 'none']));
    expect(spec?.run).toEqual(expect.arrayContaining([
      '-v', `${join(place.folder, 'Caddyfile')}:/etc/caddy/Caddyfile:ro,z`,
      '-v', `${join(place.folder, 'tls')}:/etc/caddy/tls:ro,z`,
      '-v', `${join(place.folder, 'admin')}:/run/caddy-admin:z`,
      '-v', `${join(place.folder, 'log')}:/var/log/caddy:z`,
    ]));
    expect(spec?.command).toEqual(['caddy', 'run', '--adapter', 'caddyfile', '--config', '/etc/caddy/Caddyfile']);
    expect(containers.started.filter((one) => one.name === place.name)).toEqual([{ name: place.name, unanswered: undefined }]);
  });

  it('is made again, its folder laid out afresh, when it runs but does not answer', async () => {
    const place = await placed();
    await caddyContainer(place).start(ctx, quiet, 'it answered 503');
    expect(readFileSync(join(place.folder, 'Caddyfile'), 'utf8')).toBe(readFileSync(place.caddyfile, 'utf8'));
    expect(containers.started.filter((one) => one.name === place.name)).toEqual([{ name: place.name, unanswered: 'it answered 503' }]);
  });

  it.each(['{"INGRESS_DOMAIN":1}', '["INGRESS_DOMAIN"]', 'null'])('is refused when its environment, %s, is not a JSON object of strings, saying so', async (env) => {
    const place = { ...await placed(), env };
    expect(() => caddyContainer(place)).toThrow(`a Caddy container's env is a JSON object of strings; ${env} is not`);
  });

  it('is removed, through the step its recorded place describes, with its container and its folder', async () => {
    const place = await placed();
    await caddyContainer(place).start(ctx, quiet);
    const said: string[] = [];
    await caddy.step(place).remove(ctx, { line: (text) => { said.push(text); } });
    expect(containers.removed).toContain(place.name);
    expect(existsSync(place.folder)).toBe(false);
    expect(said).toEqual([`removed the container ${place.name} and ${place.folder}`]);
  });
});

describe('wiping people\'s routes from root\'s Caddy', () => {
  it('is refused for an empty stamp, which would remove every route, and touches none', async () => {
    const routes = await folder();
    await writeFile(join(routes, 'k1234-app.caddy'), 'kept\n');
    const wipe = caddyWipe({ admin: () => ({ socket: join(routes, 'admin.sock') }), caddyfile: join(routes, 'Caddyfile'), routes: [routes] });
    await expect(wipe({}, quiet, { mark: '' })).rejects.toThrow('a wipe scoped by an empty stamp would remove every route; name the stamp, or no scope to wipe everything');
    expect(existsSync(join(routes, 'k1234-app.caddy'))).toBe(true);
  });
});

const ADMIN = 'http://caddy-admin.koala.test';
let configStatus = 200;
let loadStatus = 200;
const loaded: { body: string; type: string | null }[] = [];

const caddyAdmin = interceptHttp(
  http.get(`${ADMIN}/config/`, () => new HttpResponse('{}', { status: configStatus })),
  http.post(`${ADMIN}/load`, async ({ request }) => {
    loaded.push({ body: await request.text(), type: request.headers.get('content-type') });
    return new HttpResponse(loadStatus === 200 ? '' : 'adapting config: unknown directive\n', { status: loadStatus });
  }),
);

describe('Caddy answering on its admin API', () => {
  const admin = { url: ADMIN };
  const provider = { running: async () => ({ done: true as const }), start: async () => undefined, ended: async () => undefined };

  it('is ready once its admin API gives its config', async () => {
    configStatus = 200;
    expect(await caddyStep(provider, () => admin).check({}, quiet)).toEqual({ done: true });
  });

  it('is not ready while it answers anything else, saying what it answered', async () => {
    configStatus = 503;
    const refused = await caddyAnswers(admin)().then(() => undefined, (err: unknown) => err);
    expect(refused).toMatchObject({ message: 'it answered 503', status: 503 });
  });

  it('is waited for while its admin API cannot be reached yet, which is how a Caddy that is starting looks', async () => {
    caddyAdmin.use(http.get(`${ADMIN}/config/`, () => HttpResponse.error()));
    const refused = await caddyAnswers(admin)().then(() => undefined, (err: unknown) => err);
    expect(failureOf(refused).kind).toBe('temporary');
  });
});

describe('wiping people\'s routes from root\'s Caddy, which answers', () => {
  async function routed() {
    const at = await folder();
    const apps = join(at, 'apps');
    const sites = join(at, 'instance-sites');
    await mkdir(apps);
    await mkdir(sites);
    for (const name of ['k1a-shop.caddy', 'k2b-blog.caddy']) await writeFile(join(apps, name), 'route\n');
    await mkdir(join(sites, 'k1a-site'));
    await writeFile(join(sites, 'k1a-site', 'site.caddy'), 'route\n');
    const caddyfile = join(at, 'Caddyfile');
    await writeFile(caddyfile, ':80 {\n  import apps/*\n}\n');
    return { apps, sites, caddyfile, wipe: caddyWipe({ admin: () => ({ url: ADMIN }), caddyfile, routes: [apps, sites, join(at, 'never-made')] }) };
  }

  it('removes only the routes the stamp begins and reloads the base config, naming what it removed', async () => {
    loadStatus = 200;
    loaded.length = 0;
    const { apps, sites, caddyfile, wipe } = await routed();
    const said: string[] = [];
    await wipe({}, { line: (text) => { said.push(text); } }, { mark: 'k1a' });
    expect(existsSync(join(apps, 'k1a-shop.caddy'))).toBe(false);
    expect(existsSync(join(sites, 'k1a-site'))).toBe(false);
    expect(existsSync(join(apps, 'k2b-blog.caddy'))).toBe(true);
    expect(loaded).toEqual([{ body: readFileSync(caddyfile, 'utf8'), type: 'text/caddyfile' }]);
    expect(said).toEqual([`removed the routes stamped k1a: ${join(apps, 'k1a-shop.caddy')}, ${join(sites, 'k1a-site')}; reloaded the base config`]);
  });

  it('is gone once no route the stamp begins is left, naming those that are', async () => {
    loadStatus = 200;
    const { apps, sites, caddyfile, wipe } = await routed();
    const gone = caddyGone({ admin: () => ({ url: ADMIN }), caddyfile, routes: [apps, sites] });
    expect(await gone({}, { mark: 'k1a' })).toEqual({ done: false, why: `still there: ${join(apps, 'k1a-shop.caddy')}, ${join(sites, 'k1a-site')}` });
    await wipe({}, quiet, { mark: 'k1a' });
    expect(await gone({}, { mark: 'k1a' })).toEqual({ done: true });
    expect(await gone({}, {})).toEqual({ done: false, why: `still there: ${join(apps, 'k2b-blog.caddy')}` });
  });

  it('removes every route when no stamp scopes it', async () => {
    loadStatus = 200;
    const { apps, sites, wipe } = await routed();
    const said: string[] = [];
    await wipe({}, { line: (text) => { said.push(text); } }, {});
    expect(readdirSync(apps)).toEqual([]);
    expect(readdirSync(sites)).toEqual([]);
    expect(said[0]).toMatch(/^removed every person's route and reloaded the base config \(.+\)$/);
  });

  it('says there were none to remove when the stamp begins no route', async () => {
    loadStatus = 200;
    const { wipe } = await routed();
    const said: string[] = [];
    await wipe({}, { line: (text) => { said.push(text); } }, { mark: 'k9z' });
    expect(said).toEqual(['the routes stamped k9z: none to remove; reloaded the base config']);
  });

  it('fails, saying what Caddy answered, when Caddy refuses its base config', async () => {
    loadStatus = 400;
    const { caddyfile, wipe } = await routed();
    await expect(wipe({}, quiet, { mark: 'k1a' })).rejects.toThrow(`Caddy refused its base config from ${caddyfile} (400): adapting config: unknown directive`);
  });
});
