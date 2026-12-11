import { existsSync, readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { failureOf } from '@koala/engine-core/failures';
import { fakeCommands } from '@koala/provision/testing';
import { runCaddyFolder, testCaddyPlace } from '../../testing/caddy-place.js';
import { scratch } from '../../testing/scratch.js';
import { checkoutKey, runFolder } from '../run.js';
import { adminFailureOf, caddy, caddyAnswers, caddyContainer, caddyPlaceOf, caddyWipe, ROOT_CADDY_FOLDERS } from './caddy.js';

const longSocket = join('/tmp', 'x'.repeat(100), 'admin', 'admin.sock');

describe('where root\'s Caddy is placed', () => {
  it('is taken by its keys alone', () => {
    const place = testCaddyPlace('/tmp/short');
    expect(caddyPlaceOf(place)).toEqual(place);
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

const dockerWith = (state?: string) => fakeCommands((command) => {
  if (command.args?.[0] !== 'inspect') return {};
  return state === undefined ? { code: 1, stderr: 'No such object' } : { stdout: `${state} 0\n` };
});

async function placed() {
  const at = await folder();
  const caddyfile = join(at, 'Caddyfile.source');
  await writeFile(caddyfile, '{\n  admin unix//run/caddy-admin/admin.sock|0660\n}\n');
  return testCaddyPlace(join(at, 'caddy'), { caddyfile, tls: 'tls internal\n', env: { INGRESS_DOMAIN: 'people.test' } });
}

describe('root\'s Caddy in a container of a test run\'s own', () => {
  it('is started with its config and certificate laid out in its folder and every folder mounted where Caddy reads it', async () => {
    const place = await placed();
    const commands = dockerWith();
    await caddyContainer(place).start({ commands }, quiet);
    for (const inner of ROOT_CADDY_FOLDERS) expect(existsSync(join(place.folder, inner))).toBe(true);
    expect(readFileSync(join(place.folder, 'Caddyfile'), 'utf8')).toBe(readFileSync(place.caddyfile, 'utf8'));
    expect(readFileSync(join(place.folder, 'tls', 'koala.caddy'), 'utf8')).toBe('tls internal\n');
    const run = commands.ran.find((command) => command.args?.[0] === 'run')?.args ?? [];
    expect(run).toEqual(expect.arrayContaining(['--name', place.name, '-e', 'INGRESS_DOMAIN=people.test', '--network', 'none']));
    expect(run).toEqual(expect.arrayContaining([
      '-v', `${join(place.folder, 'Caddyfile')}:/etc/caddy/Caddyfile:ro,z`,
      '-v', `${join(place.folder, 'tls')}:/etc/caddy/tls:ro,z`,
      '-v', `${join(place.folder, 'admin')}:/run/caddy-admin:z`,
      '-v', `${join(place.folder, 'log')}:/var/log/caddy:z`,
    ]));
    expect(run.slice(-7)).toEqual([place.image, 'caddy', 'run', '--adapter', 'caddyfile', '--config', '/etc/caddy/Caddyfile']);
  });

  it('is refused when its environment is not a JSON object of strings, saying so', async () => {
    const place = { ...await placed(), env: '{"INGRESS_DOMAIN":1}' };
    expect(() => caddyContainer(place)).toThrow('a Caddy container\'s env is a JSON object of strings; {"INGRESS_DOMAIN":1} is not');
  });

  it('is removed, through the step its recorded place describes, with its container and its folder', async () => {
    const place = await placed();
    await caddyContainer(place).start({ commands: dockerWith() }, quiet);
    const commands = dockerWith('running');
    const said: string[] = [];
    await caddy.step(place).remove({ commands }, { line: (text) => { said.push(text); } });
    expect(commands.ran.map((command) => command.args?.slice(0, 1)[0])).toEqual(['inspect', 'stop', 'rm']);
    expect(commands.ran.at(-1)?.args).toEqual(['rm', '--volumes', place.name]);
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
