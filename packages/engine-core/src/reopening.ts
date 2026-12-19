import { failureOf, retryAfterMs, statusFailure, temporaryStatus } from './failures.js';
export const REOPEN_FIRST_MS = 5_000;
export const REOPEN_MOST_MS = 60_000;
export const REOPEN_SPREAD = 0.5;

export interface Reopening {
  readonly seconds: number;
  take(): number;
  atLeast(ms: number): void;
  later(run: () => void): ReturnType<typeof setTimeout>;
  after(): Promise<void>;
  reset(): void;
}

export function reopening(firstMs = REOPEN_FIRST_MS, mostMs = REOPEN_MOST_MS, random: () => number = Math.random): Reopening {
  let wait = firstMs;
  let floor = 0;
  const grow = () => { wait = Math.min(wait * 2, Math.max(firstMs, mostMs, wait)); };
  return {
    get seconds() { return Math.round(wait / 1000); },
    take() {
      const now = Math.max(Math.round(wait * (1 - REOPEN_SPREAD * random())), floor);
      floor = 0;
      grow();
      return now;
    },
    atLeast(ms) {
      floor = Math.max(floor, ms);
      wait = Math.max(wait, ms);
    },
    later(run) {
      return setTimeout(run, this.take());
    },
    after() {
      return new Promise<void>((resume) => { this.later(resume); });
    },
    reset() {
      wait = firstMs;
      floor = 0;
    },
  };
}

export function waitOrAbort(wait: Reopening, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<void>((done, refused) => {
    const onAbort = (): void => { refused(signal.reason); };
    signal.addEventListener('abort', onAbort, { once: true });
    void wait.after().then(() => {
      signal.removeEventListener('abort', onAbort);
      done();
    });
  });
}

export async function untilAnswered(ask: () => Promise<Response>, wait: Reopening, waiting: (why: string, seconds: number) => void, signal?: AbortSignal): Promise<Response> {
  for (;;) {
    signal?.throwIfAborted();
    const answer = await ask().catch((err: unknown) => {
      if (signal?.aborted) throw signal.reason;
      const failure = failureOf(err);
      if (failure.kind === 'final') throw err;
      return failure.reason;
    });
    if (typeof answer !== 'string' && !temporaryStatus(answer.status)) {
      wait.reset();
      return answer;
    }
    const retryAfter = typeof answer === 'string' ? undefined : answer.headers.get('retry-after') ?? undefined;
    const asked = retryAfterMs(retryAfter, Date.now());
    if (asked !== undefined) wait.atLeast(asked);
    waiting(typeof answer === 'string' ? answer : statusFailure(answer.status, retryAfter).reason, wait.seconds);
    await (signal ? waitOrAbort(wait, signal) : wait.after());
  }
}
