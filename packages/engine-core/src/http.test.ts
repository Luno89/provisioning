import { describe, it, expect, vi, afterEach } from 'vitest';
import { connect } from 'node:net';
import { PassThrough } from 'node:stream';
import { dependencyFetch, takesConnection, useDependencyHttp } from './http.js';
import { failureOf } from './failures.js';

vi.mock('node:net', async (original) => ({ ...(await original<typeof import('node:net')>()), connect: vi.fn() }));

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); vi.mocked(connect).mockReset(); });

describe('the layer\'s fetch', () => {
  it('goes out through the process\'s one client, keeping everything else it was given', async () => {
    const seen: RequestInit[] = [];
    vi.stubGlobal('fetch', async (_input: unknown, init: RequestInit) => { seen.push(init); return new Response('ok'); });
    const stop = new AbortController();

    await dependencyFetch('http://model/v1/chat/completions', { method: 'POST', body: '{}', signal: stop.signal });

    expect(seen[0]).toMatchObject({ method: 'POST', body: '{}', signal: stop.signal, dispatcher: useDependencyHttp().dispatcher });
  });

  it('is one client however often it is asked for', () => {
    expect(useDependencyHttp()).toBe(useDependencyHttp());
  });
});

function socketTo(): PassThrough {
  const socket = new PassThrough();
  vi.mocked(connect).mockReturnValue(socket as unknown as ReturnType<typeof connect>);
  return socket;
}

describe('whether a port takes a connection', () => {
  it('is so once the connection opens, which it then closes, asking nothing', async () => {
    const socket = socketTo();
    const taken = takesConnection('model.lan', 8080);
    socket.emit('connect');
    await expect(taken).resolves.toBeUndefined();
    expect(vi.mocked(connect)).toHaveBeenCalledWith({ host: 'model.lan', port: 8080 });
    expect(socket.destroyed).toBe(true);
  });

  it('is not when the connection fails, with the failure it had', async () => {
    const socket = socketTo();
    const taken = takesConnection('model.lan', 8080);
    socket.emit('error', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));
    await expect(taken).rejects.toMatchObject({ code: 'ECONNREFUSED' });
  });

  it('is not when the connection has not opened by the connect limit, a failure taken as temporary', async () => {
    vi.useFakeTimers();
    socketTo();
    const taken = takesConnection('model.lan', 8080, 300).catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(300);
    const unopened = await taken;
    expect(unopened).toMatchObject({ code: 'ETIMEDOUT', message: 'it did not finish connecting within 0.3 s' });
    expect(failureOf(unopened).kind).toBe('temporary');
  });
});
