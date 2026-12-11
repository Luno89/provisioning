import { AssertionError } from 'node:assert';
import { failureOf, statusFailure } from './failures.js';
import { reopening, type Reopening } from './reopening.js';
import { Hopeless, until, type Judged, type Source } from './until.js';

export class Waiting {
  private declare readonly brand: 'waiting';
  constructor(readonly state: string) {}
}

export const waiting = (state: string): Waiting => new Waiting(state);

export type Found = string | number | bigint | symbol | true | object;

export type Ended = () => Promise<string | undefined | false | void>;

export type Probe<T> = { found: T } | { waiting: string } | { ended: string } | { error: unknown };

export const PROBE_FIRST_MS = 500;
export const PROBE_MOST_MS = 2000;

export const probing = (): Reopening => reopening(PROBE_FIRST_MS, PROBE_MOST_MS);

export function pacedBy(pause: (ms: number) => Promise<unknown>, pace: Reopening = probing()): Reopening {
  const after = async (): Promise<void> => { await pause(pace.take()); };
  return {
    get seconds() { return pace.seconds; },
    take: () => pace.take(),
    later: (run) => setTimeout(() => { void after().then(run); }, 0),
    after,
    reset: () => { pace.reset(); },
  };
}

const NOT_THERE_YET = new Set([404, 409, 425]);
const MISTAKES = [TypeError, ReferenceError, RangeError, SyntaxError];
const NOTHING = 'a look answered nothing; answer what was found, or waiting(the state it is in)';

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function stillComing(err: unknown): string | undefined {
  if (err instanceof Hopeless || err instanceof AssertionError) return undefined;
  if (MISTAKES.some((kind) => err instanceof kind) && failureOf(err).kind !== 'temporary') return undefined;
  const status = (err as { response?: { status?: number } } | undefined)?.response?.status;
  if (status !== undefined && !NOT_THERE_YET.has(status) && statusFailure(status).kind === 'final') return undefined;
  return messageOf(err);
}

export function probed<T extends Found>(what: string, look: () => Promise<T | Waiting>, ended?: Ended, pace: Reopening = probing()): Source<Probe<T>> {
  return (listener) => {
    let closed = false;
    let last = '';
    const once = async (): Promise<void> => {
      let found: T | Waiting;
      try {
        found = await look();
      } catch (err) {
        const still = stillComing(err);
        if (still === undefined) {
          if (!closed) listener.change({ error: err });
          return;
        }
        found = waiting(still);
      }
      if (closed) return;
      if (found === undefined || found === null || (found as unknown) === false) {
        listener.change({ error: new TypeError(`${what}: ${NOTHING}`) });
        return;
      }
      if (!(found instanceof Waiting)) {
        listener.change({ found });
        return;
      }
      last = found.state;
      let reason: string | undefined | false | void;
      try {
        reason = ended ? await ended() : undefined;
      } catch (err) {
        const still = stillComing(err);
        if (still === undefined) {
          if (!closed) listener.change({ error: err });
          return;
        }
        last = `its end could not be read: ${still}`;
      }
      if (closed) return;
      if (reason) {
        listener.change({ ended: `${reason}${last && !reason.includes(last) ? ` (${last.slice(0, 200)})` : ''}` });
        return;
      }
      listener.change({ waiting: last.slice(0, 200) });
      void pace.after().then(() => { if (!closed) void once(); });
    };
    void once();
    return {
      close: () => { closed = true; },
    };
  };
}

export function judgeProbe<T>(probe: Probe<T>): Judged<T> {
  if ('found' in probe) return { done: probe.found };
  if ('ended' in probe) return { hopeless: probe.ended };
  if ('error' in probe) throw probe.error;
  return { waiting: probe.waiting };
}

export interface Probing {
  pace?: Reopening | undefined;
  say?: ((what: string, waiting: string) => void) | undefined;
}

export function untilFound<T extends Found>(what: string, look: () => Promise<T | Waiting>, ended?: Ended, probing: Probing = {}): Promise<T> {
  const { say } = probing;
  return until(what, probed(what, look, ended, probing.pace), judgeProbe, say ? (state) => { say(what, state); } : undefined);
}
