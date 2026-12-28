import { describe, expect, it, vi } from 'vitest';
import type { Server as SocketServer } from 'socket.io';
import { tryAgainAfterRefusal } from '@koala/engine-core/socket-again';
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

const answerOf = async (middleware: Middleware): Promise<Error | undefined> => new Promise((resolve) => middleware({ request: {} }, resolve));

const signedIn = () => ({
  auth: { sessionOf: vi.fn(async () => undefined), sessionHandle: vi.fn() },
  sessionSockets: { track: vi.fn(), forget: vi.fn() },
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
    signSocketsIn(io, { auth: { sessionOf, sessionHandle: vi.fn() } as never, sessionSockets: { track: vi.fn(), forget: vi.fn() } });
    const signed = { request: { cookie: 'bo' }, data: {} };
    const refused = { request: {}, data: {} };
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
    const socket = { request: {}, data: {} };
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
