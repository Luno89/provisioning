import { describe, expect, it, vi } from 'vitest';
import type { Server as SocketServer } from 'socket.io';
import { tryAgainAfterRefusal } from '@koala/engine-core/socket-again';
import { signSocketsIn } from './socket-sign-in.js';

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
