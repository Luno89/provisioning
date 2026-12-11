import { failureOf, statusFailure } from '@koala/engine-core/failures';
import { boundedLine, boundedWhy, progressCredential, type MachineProgress, type ProgressState } from '@koala/engine-core/machine-progress';
import { JOIN_PROGRESS_PATH } from '@koala/engine-core/machine-join';
import { reopening, untilAnswered, type Reopening } from '@koala/engine-core/reopening';
import { Hopeless, type Reporter, type StepName } from '@koala/provision';

export interface ProgressSink {
  tell(progress: MachineProgress): Promise<void>;
}

export const reasonOf = (err: unknown): string => {
  const message = err instanceof Error ? err.message : String(err);
  return err instanceof Error && err.cause instanceof Error ? `${message} (${err.cause.message})` : message;
};

export interface RootAsking {
  unreachable: string;
  refused: string;
}

export async function askRoot(fetcher: typeof fetch, url: string, init: RequestInit, asking: RootAsking): Promise<Response> {
  let response: Response;
  try {
    response = await fetcher(url, init);
  } catch (err) {
    if (failureOf(err).kind === 'final') throw new Hopeless(`root ${asking.unreachable}: ${reasonOf(err)}`, { cause: err });
    throw err;
  }
  if (response.ok || statusFailure(response.status).kind === 'temporary') return response;
  const said = (await response.text()).trim();
  throw new Hopeless(`root ${asking.refused} (${response.status}): ${said}`);
}

const TELLING: RootAsking = { unreachable: 'could not be told this machine\'s progress', refused: 'did not take this machine\'s progress' };

export interface RootTelling {
  waiting: (why: string, seconds: number) => void;
  reopening?: Reopening;
  signal?: AbortSignal;
}

export function rootProgress(url: string, credential: string | (() => Promise<string>), fetcher: typeof fetch, telling: RootTelling): ProgressSink {
  const wait = telling.reopening ?? reopening();
  const post = async (progress: MachineProgress): Promise<Response> =>
    askRoot(fetcher, url, { method: 'POST', headers: { 'content-type': 'application/json', ...progressCredential(typeof credential === 'string' ? credential : await credential()) }, body: JSON.stringify(progress) }, TELLING);
  return {
    tell: async (progress) => {
      await untilAnswered(() => post(progress), wait, telling.waiting, telling.signal);
    },
  };
}

export const rootUrlOf = (rootUrl: string, path: string): string => `${rootUrl.replace(/\/+$/, '')}${path}`;

export interface RootReporting {
  lines?: boolean;
  ending?: { stage: string; url: string; revision: () => Promise<number> };
}

export function rootReporter(sink: ProgressSink, reporting: RootReporting = {}): Reporter {
  let told = Promise.resolve();
  let lineLost: { err: unknown } | undefined;
  const tell = (step: StepName, state: ProgressState, extra: Partial<MachineProgress> = {}) => sink.tell({ stage: step.id, title: step.title, state, ...extra });
  const ended = async (step: StepName): Promise<Partial<MachineProgress>> => {
    const { ending } = reporting;
    return ending?.stage === step.id ? { url: ending.url, revision: await ending.revision() } : {};
  };
  const inTurn = (telling: () => Promise<void>): Promise<void> => {
    const next = told.then(() => {
      if (lineLost) throw lineLost.err;
      return telling();
    });
    told = next.catch((err: unknown) => { lineLost ??= { err }; });
    return next;
  };
  return {
    started: (step) => inTurn(() => tell(step, 'started')),
    alreadyDone: (step) => inTurn(async () => tell(step, 'already-done', await ended(step))),
    line: (step, text) => {
      if (!reporting.lines || text.trim() === '') return;
      inTurn(() => tell(step, 'started', { line: boundedLine(text) })).catch((err: unknown) => { lineLost ??= { err }; });
    },
    done: (step) => inTurn(async () => tell(step, 'done', await ended(step))),
    failed: (step, failure) => inTurn(() => tell(step, 'failed', { why: boundedWhy(failure.why) })),
  };
}

export const joinRootReporter = (fetcher: typeof fetch, say: (line: string) => void, again?: Reopening) => (rootUrl: string, code: string): Reporter =>
  rootReporter(rootProgress(rootUrlOf(rootUrl, JOIN_PROGRESS_PATH), code, fetcher, {
    waiting: (why, seconds) => { say(`root cannot be reached yet (${why}); telling it again in ${seconds} s`); },
    ...(again ? { reopening: again } : {}),
  }));
