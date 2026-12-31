import { failureOf } from './failures.js';
import { reopening, type Reopening } from './reopening.js';
import { SERVER_CLOSED } from './socket-again.js';

export interface LinkAgain {
  who: string;
  to: string;
  say: (line: string) => void;
  stopped: () => boolean;
  again?: Reopening | undefined;
  tokenRefused?: (() => unknown) | undefined;
  refusedForGood?: ((cause: unknown, reason: string) => void) | undefined;
}

export interface LinkedSocket {
  readonly active: boolean;
  connect(): unknown;
  on(event: string, listener: (said?: unknown) => void): unknown;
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

export function connectsAgainByItself(socket: LinkedSocket, link: LinkAgain): void {
  const again = link.again ?? reopening();
  let scheduled = false;
  const connectAgain = (): void => {
    if (link.stopped() || scheduled) return;
    scheduled = true;
    link.say(`${link.who} connects to ${link.to} again in ${again.seconds} s`);
    void again.after().then(() => {
      scheduled = false;
      if (!link.stopped()) socket.connect();
    });
  };
  socket.on('connect', () => { again.reset(); });
  socket.on('disconnect', (reason) => { if (reason === SERVER_CLOSED) connectAgain(); });
  socket.on('connect_error', (err) => {
    if (socket.active || link.stopped()) return;
    const cause = link.tokenRefused?.() ?? err;
    const failure = failureOf(cause);
    if (failure.kind === 'temporary') connectAgain();
    else link.refusedForGood?.(cause, failure.reason);
  });
}
