import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import type { Server as SocketServer } from 'socket.io';
import { SESSION_TOKEN, SESSION_TOKEN_DUE, tryAgainAfterRefusal } from '@koala/engine-core/socket-again';
import { allowed, COLLABORATOR_ROLE, projectResource } from '../lib/permissions.js';
import { principalOfSocket, renewPrincipalOfSocket, signSocketsIn } from './socket-sign-in.js';

type Middleware = (socket: unknown, next: (err?: Error) => void) => void;

function namespaceAt(name: string) {
  const middlewares: Middleware[] = [];
  return {
    name,
    middlewares,
    use: (fn: Middleware) => { middlewares.push(fn); },
    disconnectSockets: vi.fn<(close: boolean) => void>(),
  };
}

function socketServer() {
  const main = namespaceAt('/');
  const machines = namespaceAt('/machines');
  const io = {
    engine: { use: vi.fn() },
    sockets: main,
    _nsps: new Map([['/', main], ['/machines', machines]]),
    use: main.use,
    on: vi.fn(),
  };
  return { io: io as unknown as SocketServer, main, machines };
}

const answerOf = async (middleware: Middleware): Promise<Error | undefined> => new Promise((resolve) => middleware({ request: {}, handshake: { auth: {} } }, resolve));

const signedIn = () => ({
  auth: { sessionOf: vi.fn(async () => undefined), sessionHandle: vi.fn() },
  sessionSockets: { track: vi.fn(), forget: vi.fn(), renewed: vi.fn() },
});

describe('a connection signed in with a token that runs out', () => {
  const NOW = 1_000_000;
  const bo = { id: 'bo', email: 'bo@example.com' };
  const onP1 = { kind: 'person' as const, id: 'bo', claims: [{ role: 'person' as const }, { role: 'collaborator' as const, project: 'p1' }] };
  const onNothing = { kind: 'person' as const, id: 'bo', claims: [{ role: 'person' as const }] };
  const held = (sessionId: string, until: number | undefined, over: { user?: typeof bo; principal?: typeof onP1 | typeof onNothing } = {}) =>
    ({ user: bo, principal: onP1, sessionId, sessionAt: 1, ...(until === undefined ? {} : { until }), ...over });

  type Answer = ReturnType<typeof held> | { refused: string } | { forbidden: string } | Error;

  async function connected(first: Answer, later: Record<string, Answer> = {}) {
    const { io, main } = socketServer();
    const scheduled: Array<{ ms: number; run: () => void; over: boolean }> = [];
    const after = (ms: number, run: () => void) => {
      const one = { ms, run: () => { one.over = true; run(); }, over: false };
      scheduled.push(one);
      return () => { one.over = true; };
    };
    const sessionSockets = { track: vi.fn(), forget: vi.fn(), renewed: vi.fn() };
    const sessionOf = vi.fn(async (_request: unknown, token?: string) => {
      const answer = token === 'first' ? first : later[token ?? ''];
      if (answer instanceof Error) throw answer;
      return answer;
    });
    signSocketsIn(io, { auth: { sessionOf, sessionHandle: vi.fn() } as never, sessionSockets, now: () => NOW, after });
    const heard = new EventEmitter();
    const sent: unknown[] = [];
    const socket = {
      id: 'socket-1', connected: true, request: {}, data: {} as Record<string, unknown>, handshake: { auth: { token: 'first' } },
      on: (event: string, run: (said?: unknown) => void) => heard.on(event, run),
      emit: (event: string) => { sent.push(event); },
      disconnect: vi.fn(() => {
        socket.connected = false;
        heard.emit('disconnect');
      }),
    };
    const refused = await answerOf((_socket, next) => main.middlewares[0]!(socket, next));
    if (!refused) (vi.mocked(io.on).mock.calls[0]![1] as unknown as (connection: unknown) => void)(socket);
    const settled = () => new Promise((done) => { setImmediate(done); });
    return {
      refused, socket, sent, scheduled, sessionSockets, sessionOf,
      waiting: () => scheduled.filter(({ over }) => !over).map(({ ms }) => ms),
      due: () => { scheduled.find(({ over }) => !over)!.run(); },
      present: async (token: unknown) => { heard.emit(SESSION_TOKEN, { token }); await settled(); },
      settled,
    };
  }

  it('is asked for a fresh token a minute before, and goes on under it instead of ending with the old one', async () => {
    const cli = await connected(held('token-1', NOW + 300_000), { fresh: held('token-2', NOW + 540_000) });
    expect([cli.sent, cli.waiting()]).toEqual([[], [240_000]]);
    cli.due();
    expect([cli.sent, cli.waiting()]).toEqual([[SESSION_TOKEN_DUE], [300_000]]);
    await cli.present('fresh');
    expect(cli.waiting()).toEqual([480_000]);
    expect(cli.sessionSockets.track).toHaveBeenLastCalledWith(cli.socket, { sessionId: 'token-2', personId: 'bo', sessionAt: 1, until: NOW + 540_000 });
    expect(cli.sessionSockets.renewed).not.toHaveBeenCalled();
    expect(cli.socket.disconnect).not.toHaveBeenCalled();
  });

  it('is closed when its token runs out and no fresh one came', async () => {
    const cli = await connected(held('token-1', NOW + 300_000));
    cli.due();
    cli.due();
    expect(cli.socket.disconnect).toHaveBeenCalledWith(true);
    expect(cli.sessionSockets.forget).toHaveBeenCalledWith('socket-1');
    expect(cli.waiting()).toEqual([]);
  });

  it.each([
    ['is refused', { refused: 'This token was issued before your sessions were revoked.' }],
    ['is someone else\'s', held('token-2', NOW + 540_000, { user: { id: 'cy', email: 'cy@example.com' } })],
    ['does not say when it ends', held('token-2', undefined)],
  ] as const)('is closed at once when the fresh token %s', async (_what, fresh) => {
    const cli = await connected(held('token-1', NOW + 300_000), { fresh });
    await cli.present('fresh');
    expect(cli.socket.disconnect).toHaveBeenCalledWith(true);
    expect(cli.sessionSockets.track).toHaveBeenCalledTimes(1);
    expect(cli.waiting()).toEqual([]);
  });

  it('is closed at once when what it sends as a token is none', async () => {
    const cli = await connected(held('token-1', NOW + 300_000));
    await cli.present(7);
    expect(cli.socket.disconnect).toHaveBeenCalledWith(true);
    expect(cli.sessionOf).toHaveBeenCalledTimes(1);
  });

  it('keeps the time it had when the fresh token could not be checked just now', async () => {
    const cli = await connected(held('token-1', NOW + 300_000), { fresh: new Error('the database did not answer') });
    await cli.present('fresh');
    expect(cli.socket.disconnect).not.toHaveBeenCalled();
    expect(cli.waiting()).toEqual([240_000]);
  });

  it('moves to what the person may do now when the fresh token says it changed', async () => {
    const cli = await connected(held('token-1', NOW + 300_000), { fresh: held('token-2', NOW + 540_000, { principal: onNothing }) });
    await cli.present('fresh');
    expect(cli.sessionSockets.renewed).toHaveBeenCalledWith('token-2', onNothing);
    expect(principalOfSocket(cli.socket)).toEqual(onNothing);
  });

  it('is not taken up again when it closed while its fresh token was being checked', async () => {
    const cli = await connected(held('token-1', NOW + 300_000), { fresh: held('token-2', NOW + 540_000) });
    const presenting = cli.present('fresh');
    cli.socket.disconnect();
    await presenting;
    expect(cli.sessionSockets.track).toHaveBeenCalledTimes(1);
    expect(cli.waiting()).toEqual([]);
  });

  it('tells a token it refuses why, and gives nothing to try again', async () => {
    const old = await connected({ refused: 'you are not on this Koala' });
    expect([old.refused?.message, tryAgainAfterRefusal(old.refused)]).toEqual(['Unauthorized: you are not on this Koala', false]);
    expect((await connected({ forbidden: 'the CLI cannot do that at root' })).refused?.message).toBe('the CLI cannot do that at root');
  });

  it('is never asked for a token when it is a browser\'s, which its session ends', async () => {
    const browser = await connected(held('s1', undefined), { fresh: held('token-2', NOW + 540_000) });
    await browser.present('fresh');
    expect([browser.waiting(), browser.sessionOf.mock.calls.length]).toEqual([[], 1]);
  });
});

describe('a backend that stops taking connections', () => {
  it('closes every connection in every namespace and asks each new one, wherever it comes in, to try again', async () => {
    const { io, main, machines } = socketServer();
    const deps = signedIn();
    signSocketsIn(io, deps).stopTaking();

    expect(main.disconnectSockets).toHaveBeenCalledWith(true);
    expect(machines.disconnectSockets).toHaveBeenCalledWith(true);

    const atMain = await Promise.all(main.middlewares.map(answerOf));
    const atMachines = await Promise.all(machines.middlewares.map(answerOf));
    expect(atMain).toHaveLength(1);
    expect(atMachines).toHaveLength(1);
    for (const refused of [...atMain, ...atMachines]) {
      expect(refused?.message).toBe('this backend is stopping; try again');
      expect(tryAgainAfterRefusal(refused)).toBe(true);
    }
    expect(deps.auth.sessionOf).not.toHaveBeenCalled();
  });

  it('still signs connections in until it is told to stop', async () => {
    const { io, main, machines } = socketServer();
    signSocketsIn(io, signedIn());

    const [refused] = await Promise.all(main.middlewares.map(answerOf));
    expect(refused?.message).toBe('Unauthorized');
    expect(tryAgainAfterRefusal(refused)).toBe(false);
    expect(machines.middlewares).toEqual([]);
    expect(machines.disconnectSockets).not.toHaveBeenCalled();
  });

  it('keeps on a connection the claims its session was signed in with, and none on one it refused', async () => {
    const { io, main } = socketServer();
    const principal = { kind: 'person' as const, id: 'bo', claims: [{ role: 'person' as const }, { role: 'collaborator' as const, project: 'p1' }] };
    const sessionOf = vi.fn(async (request: { cookie?: string }) => (request.cookie === 'bo' ? { user: { id: 'bo', email: 'bo@example.com' }, principal, sessionId: 's1', sessionAt: 1 } : undefined));
    signSocketsIn(io, { auth: { sessionOf, sessionHandle: vi.fn() } as never, sessionSockets: { track: vi.fn(), forget: vi.fn(), renewed: vi.fn() } });
    const signed = { request: { cookie: 'bo' }, handshake: { auth: {} }, data: {} };
    const refused = { request: {}, handshake: { auth: {} }, data: {} };
    const middleware = main.middlewares[0]!;
    expect(await answerOf((_socket, next) => middleware(signed, next))).toBeUndefined();
    expect((await answerOf((_socket, next) => middleware(refused, next)))?.message).toBe('Unauthorized');
    expect(principalOfSocket(signed)).toEqual(principal);
    expect(principalOfSocket(refused)).toBeUndefined();
  });

  it('answers for a connection with the claims its session was renewed with, keeping who it is signed in as', async () => {
    const { io, main } = socketServer();
    const onP1 = { kind: 'person' as const, id: 'bo', claims: [{ role: 'person' as const }, { role: 'collaborator' as const, project: 'p1' }] };
    const onNothing = { kind: 'person' as const, id: 'bo', claims: [{ role: 'person' as const }] };
    const user = { id: 'bo', email: 'bo@example.com' };
    signSocketsIn(io, { ...signedIn(), auth: { sessionOf: vi.fn(async () => ({ user, principal: onP1, sessionId: 's1', sessionAt: 1 })), sessionHandle: vi.fn() } as never });
    const socket = { request: {}, handshake: { auth: {} }, data: {} };
    await answerOf((_socket, next) => main.middlewares[0]!(socket, next));
    const p1 = projectResource({ id: 'p1', ownerId: 'ann', roles: [COLLABORATOR_ROLE] });
    expect(allowed(principalOfSocket(socket)!, 'see', p1)).toBe(true);

    renewPrincipalOfSocket(socket, onNothing);

    expect(allowed(principalOfSocket(socket)!, 'see', p1)).toBe(false);
    expect(socket.data).toMatchObject({ user, session: { sessionId: 's1', personId: 'bo' } });
  });

  it('puts its stopping refusal ahead of existing namespace middleware so shutting down beats auth errors', async () => {
    const { io, machines } = socketServer();
    const authFirst = vi.fn<Middleware>((_socket, next) => next(new Error('Unauthorized')));
    const fns: Middleware[] = [authFirst];
    Object.assign(machines, { _fns: fns });

    signSocketsIn(io, signedIn()).stopTaking();

    expect(fns).toHaveLength(2);
    const refused = await answerOf(fns[0]!);
    expect(refused?.message).toBe('this backend is stopping; try again');
    expect(tryAgainAfterRefusal(refused)).toBe(true);
    expect(authFirst).not.toHaveBeenCalled();
  });
});
