import { EventEmitter } from 'node:events';
import type { Socket } from 'socket.io-client';
import { describe, expect, it, vi } from 'vitest';
import type { Reopening } from '@koala/engine-core/reopening';
import { refusedForNow } from '@koala/engine-core/socket-again';
import { MACHINE_CLIENT_TOKEN } from '@koala/engine-core/machine-join';
import { linkToRoot } from './root-link.js';
import { rootRemoval } from './machine-removal.js';

function linked(freshToken: () => Promise<string> = async () => 'token', meshIp: () => Promise<string | undefined> = async () => undefined) {
  const socket = Object.assign(new EventEmitter(), { connected: true, io: { opts: { reconnection: true } }, connect: vi.fn(), close: vi.fn() });
  const said: string[] = [];
  let pauses = 0;
  let auth!: (answer: (data: { token?: string }) => void) => void;
  const onRemoved = vi.fn(async () => undefined);
  const onRemovedEnd = vi.fn();
  const again: Reopening = { get seconds() { return 5; }, take: () => 5000, atLeast: () => undefined, later: () => { throw new Error('asked again through after()'); }, after: async () => { pauses += 1; }, reset: () => undefined };
  const link = linkToRoot({
    rootUrl: 'https://root.test',
    client: { token: async () => 'token', freshToken },
    meshIp,
    onKoala: () => undefined,
    onRemoved,
    onRemovedEnd,
    say: (line) => said.push(line),
    connect: (_url, options) => {
      auth = (options as { auth: typeof auth }).auth;
      return socket as unknown as Socket;
    },
    again,
  });
  const settled = () => new Promise((done) => setImmediate(done));
  const refusedAfterAsking = async () => {
    await new Promise<void>((answered) => { auth(() => answered()); });
    socket.emit('connect_error', new Error('Unauthorized: send a token of this machine\'s key'));
    await settled();
  };
  return { socket, said, link, auth: (answer: (data: { token?: string }) => void) => auth(answer), pauses: () => pauses, settled, refusedAfterAsking, onRemoved, onRemovedEnd };
}

describe('a machine\'s link to root asking root for a token as it connects', () => {
  const answeredWith = (machine: ReturnType<typeof linked>) => new Promise<{ token?: string }>((done) => { machine.auth(done); });

  it('connects with the fresh token root gives it', async () => {
    const machine = linked(async () => 'fresh-from-root');
    expect(await answeredWith(machine)).toEqual({ token: 'fresh-from-root' });
    expect(machine.said).toEqual([]);
  });

  it('connects without a token, saying root gave it none and why, when root cannot give it one', async () => {
    const machine = linked(async () => { throw new Error('root is restarting'); });
    expect(await answeredWith(machine)).toEqual({});
    expect(machine.said).toEqual(['this machine could not take a token from root (root is restarting)']);
  });
});

describe('a machine\'s link to root as it connects', () => {
  const sent = (machine: ReturnType<typeof linked>, events: string[]) => {
    const heard: unknown[][] = [];
    for (const event of events) machine.socket.on(event, (...args: unknown[]) => heard.push([event, ...args]));
    return heard;
  };

  it('says it connected and tells root its address on the private network, after the token it holds', async () => {
    const machine = linked(undefined, async () => '100.64.0.7');
    const heard = sent(machine, [MACHINE_CLIENT_TOKEN, 'machine:mesh']);
    machine.socket.emit('connect');
    await machine.settled();
    expect(machine.said).toContain('connected to root at https://root.test');
    expect(heard).toEqual([[MACHINE_CLIENT_TOKEN, { token: 'token' }], ['machine:mesh', { ip: '100.64.0.7' }]]);
  });

  it('tells root no address while the machine has none on the private network', async () => {
    const machine = linked();
    const heard = sent(machine, [MACHINE_CLIENT_TOKEN, 'machine:mesh']);
    machine.socket.emit('connect');
    await machine.settled();
    expect(heard).toEqual([]);
  });

  it('sends nothing once the link dropped before root gave the token for it', async () => {
    const machine = linked(undefined, async () => '100.64.0.7');
    const heard = sent(machine, [MACHINE_CLIENT_TOKEN, 'machine:mesh']);
    machine.socket.emit('connect');
    machine.socket.connected = false;
    await machine.settled();
    expect(heard).toEqual([]);
  });
});

describe('a machine\'s link to root after root ends it', () => {
  it('connects again by itself, after a pause, when root closed it, as when the token it held ran out', async () => {
    const machine = linked();
    machine.socket.emit('disconnect', 'io server disconnect');
    await machine.settled();
    expect(machine.socket.connect).toHaveBeenCalledTimes(1);
    expect(machine.pauses()).toBe(1);
  });

  it('connects again by itself when root refused it only for now', async () => {
    const machine = linked();
    machine.socket.emit('connect_error', refusedForNow('Koala could not look up this machine just now'));
    await machine.settled();
    expect(machine.socket.connect).toHaveBeenCalledTimes(1);
  });

  it('stays off, saying why, when root refused it for good', async () => {
    const machine = linked();
    machine.socket.emit('connect_error', new Error('Unauthorized'));
    await machine.settled();
    expect(machine.socket.connect).not.toHaveBeenCalled();
    expect(machine.said).toContain('root refused or could not be reached: Unauthorized');
  });

  it('connects again by itself, after a pause, when root could not give it a token just now and refused it for that', async () => {
    const machine = linked(async () => { throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) }); });
    await machine.refusedAfterAsking();
    expect(machine.socket.connect).toHaveBeenCalledTimes(1);
    expect(machine.pauses()).toBe(1);
    expect(machine.onRemoved).not.toHaveBeenCalled();
  });

  it('connects again no more, says why, uninstalls what the join put there and stops, when root no longer knows this machine\'s key', async () => {
    const machine = linked(async () => { throw Object.assign(new Error('server responded with an error in the response body'), { name: 'ResponseBodyError', status: 401, error: 'invalid_client' }); });
    await machine.refusedAfterAsking();
    expect(machine.socket.connect).not.toHaveBeenCalled();
    expect(machine.pauses()).toBe(0);
    expect(machine.said).toContain('root no longer knows this machine (it refused: server responded with an error in the response body): it was removed at root, or its key was revoked, while the agent could not hear it; it uninstalls what the join put here and stops');
    expect(machine.onRemoved).toHaveBeenCalledTimes(1);
    expect(machine.onRemovedEnd).toHaveBeenCalledTimes(1);
    expect(machine.socket.io.opts.reconnection).toBe(false);
  });

  it('stays off, saying why, and uninstalls nothing, when root refused it a token for good for another reason', async () => {
    const machine = linked(async () => { throw Object.assign(new Error('unexpected HTTP response status code', { cause: new Response('', { status: 403 }) }), { name: 'ClientError' }); });
    await machine.refusedAfterAsking();
    expect(machine.socket.connect).not.toHaveBeenCalled();
    expect(machine.onRemoved).not.toHaveBeenCalled();
    expect(machine.said).toContain('root refused this machine for good (it refused the request (403)); it connects to root again only when the agent starts again');
  });

  it('closes its socket and never connects again once the machine closed its link', async () => {
    const machine = linked();
    machine.link.close();
    machine.socket.emit('disconnect', 'io server disconnect');
    await machine.settled();
    expect(machine.socket.close).toHaveBeenCalledTimes(1);
    expect(machine.socket.connect).not.toHaveBeenCalled();
    expect(machine.pauses()).toBe(0);
  });

  it('never connects again once root said the machine was removed', async () => {
    const machine = linked();
    machine.socket.emit('machine:removed');
    machine.socket.emit('disconnect', 'io server disconnect');
    await machine.settled();
    expect(machine.socket.connect).not.toHaveBeenCalled();
  });
});

describe('a machine root removes, answering before it stops', () => {
  it('uninstalls, forgets its token, tells root it uninstalled, and stops its own service only after root has the answer and closed its link', async () => {
    const happened: string[] = [];
    const removal = rootRemoval({
      remove: async () => { happened.push('uninstalled'); happened.push('token and service files gone'); },
      stop: async () => { happened.push('its own service stopped'); },
      closing: async () => undefined,
      say: () => undefined,
    });
    const socket = Object.assign(new EventEmitter(), { connected: true, io: { opts: { reconnection: true } }, connect: vi.fn(), close: vi.fn() });
    linkToRoot({
      rootUrl: 'https://root.test',
      client: { token: async () => 'token', freshToken: async () => 'token' },
      meshIp: async () => undefined,
      onKoala: () => undefined,
      ...removal,
      say: () => undefined,
      connect: () => socket as unknown as Socket,
      again: { get seconds() { return 5; }, take: () => 5000, later: () => undefined, after: async () => undefined, reset: () => undefined } as unknown as Reopening,
    });
    let answered!: (answer: { uninstalled: boolean }) => void;
    const answer = new Promise<{ uninstalled: boolean }>((done) => { answered = done; });
    socket.emit('machine:removed', (given: { uninstalled: boolean }) => { happened.push('root told it uninstalled'); answered(given); });
    expect(await answer).toEqual({ uninstalled: true });
    expect(happened).toEqual(['uninstalled', 'token and service files gone', 'root told it uninstalled']);
    socket.emit('disconnect', 'io server disconnect');
    await removal.stopped;
    expect(happened).toEqual(['uninstalled', 'token and service files gone', 'root told it uninstalled', 'its own service stopped']);
  });
});
