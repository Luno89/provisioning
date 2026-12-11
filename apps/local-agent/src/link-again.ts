import type { Socket } from 'socket.io-client';
import { failureOf } from '@koala/engine-core/failures';
import { reopening, type Reopening } from '@koala/engine-core/reopening';
import { SERVER_CLOSED } from '@koala/engine-core/socket-again';

export interface LinkAgain {
  to: string;
  say: (line: string) => void;
  stopped: () => boolean;
  again?: Reopening | undefined;
  tokenRefused?: (() => unknown) | undefined;
  refusedForGood?: ((cause: unknown, reason: string) => void) | undefined;
}

export interface HandedToken {
  auth(answer: (data: Record<string, unknown>) => void): void;
  held: string | undefined;
  readonly refused: unknown;
}

export function handedToken(fresh: () => Promise<string>, always: Record<string, unknown>, refused: (reason: string) => void): HandedToken {
  let lastRefusal: unknown;
  const handed: HandedToken = {
    held: undefined,
    get refused() { return lastRefusal; },
    auth: (answer) => {
      fresh().then((token) => {
        lastRefusal = undefined;
        handed.held = token;
        answer({ ...always, token });
      }, (err: Error) => {
        lastRefusal = err;
        refused(err.message);
        answer({ ...always });
      });
    },
  };
  return handed;
}

export function connectsAgainByItself(socket: Pick<Socket, 'on' | 'connect' | 'active'>, link: LinkAgain): void {
  const again = link.again ?? reopening();
  let scheduled = false;
  const connectAgain = (): void => {
    if (link.stopped() || scheduled) return;
    scheduled = true;
    link.say(`this machine connects to ${link.to} again in ${again.seconds} s`);
    void again.after().then(() => {
      scheduled = false;
      if (!link.stopped()) socket.connect();
    });
  };
  socket.on('connect', () => { again.reset(); });
  socket.on('disconnect', (reason: string) => { if (reason === SERVER_CLOSED) connectAgain(); });
  socket.on('connect_error', (err: Error) => {
    if (socket.active || link.stopped()) return;
    const cause = link.tokenRefused?.() ?? err;
    const failure = failureOf(cause);
    if (failure.kind === 'temporary') connectAgain();
    else link.refusedForGood?.(cause, failure.reason);
  });
}
