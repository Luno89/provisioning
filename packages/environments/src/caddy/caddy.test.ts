import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { failureOf } from '@koala/engine-core/failures';
import { testCaddyPlace } from '../../testing/caddy-place.js';
import { adminFailureOf, caddyAnswers, caddyContainer, caddyPlaceOf } from './caddy.js';

const longSocket = join('/tmp', 'x'.repeat(100), 'admin', 'admin.sock');

describe('where root\'s Caddy is placed', () => {
  it('is taken by its keys alone', () => {
    const place = testCaddyPlace('/tmp/short');
    expect(caddyPlaceOf(place)).toEqual(place);
  });

  it('is refused, by whoever builds the container, when its admin socket could not be dialled from here, saying how long the path is and what to do', () => {
    const place = testCaddyPlace(join('/tmp', 'x'.repeat(100)));
    expect(() => caddyContainer(place)).toThrow(`Caddy's admin socket would be ${longSocket}, which is ${longSocket.length} bytes, and a unix socket's path holds at most 107; place Caddy in a shorter folder`);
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
