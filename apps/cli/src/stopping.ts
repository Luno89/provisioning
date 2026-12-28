import type { EventEmitter } from 'node:events';

export class SignInStopped extends Error {
  constructor() {
    super('you stopped the sign-in, so this computer is not signed in');
    this.name = 'SignInStopped';
  }
}

const STOPS = ['SIGINT', 'SIGTERM'] as const;

export async function stoppedByPerson<T>(work: (stopped: AbortSignal) => Promise<T>, program: Pick<EventEmitter, 'once' | 'off'> = process): Promise<T> {
  const stopping = new AbortController();
  const stop = (): void => stopping.abort(new SignInStopped());
  STOPS.forEach((signal) => program.once(signal, stop));
  try {
    return await work(stopping.signal);
  } finally {
    STOPS.forEach((signal) => program.off(signal, stop));
  }
}

export const unlessStopped = <T>(stopped: AbortSignal, work: Promise<T>): Promise<T> => new Promise((done, failed) => {
  const stop = (): void => failed(stopped.reason as Error);
  if (stopped.aborted) stop();
  stopped.addEventListener('abort', stop, { once: true });
  work.then(done, failed).finally(() => stopped.removeEventListener('abort', stop));
});
