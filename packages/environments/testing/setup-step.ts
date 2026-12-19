import type { Reporter } from '@koala/provision';
import { asSetup, SetupFailed, setupFailure } from '@koala/provision/testing/setup-failed';

const STEPS = Symbol.for('koala.globalSetupSteps');
const TITLE = Symbol.for('koala.globalSetupTitle');

interface Open { title: string }

type Holder = Record<typeof STEPS, Open[] | undefined>;

const open = (): Open[] => ((globalThis as unknown as Holder)[STEPS] ??= []);

const enter = (title: string): Open => {
  const step = { title };
  open().push(step);
  return step;
};

const leave = (step: Open | undefined): void => {
  const steps = open();
  const at = step ? steps.lastIndexOf(step) : -1;
  if (at >= 0) steps.splice(at, 1);
};

export const setupStepNow = (): string | undefined => (open().length === 0 ? undefined : open().map((step) => step.title).join(' › '));

export async function duringSetupStep<T>(title: string, work: () => Promise<T> | T): Promise<T> {
  const step = enter(title);
  try {
    return await work();
  } finally {
    leave(step);
  }
}

export type GlobalSetup<P, T> = ((project: P) => Promise<T>) & { [TITLE]: string };

const TEARDOWNS = Symbol.for('koala.globalTeardowns');

interface Owed { pending: number; failed: { title: string; err: unknown }[] }

type TeardownHolder = Record<typeof TEARDOWNS, Owed | undefined>;

const owed = (): Owed => ((globalThis as unknown as TeardownHolder)[TEARDOWNS] ??= { pending: 0, failed: [] });

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

async function tornDown(title: string, teardown: () => unknown): Promise<void> {
  const teardowns = owed();
  try {
    await teardown();
  } catch (err) {
    teardowns.failed.push({ title, err });
  } finally {
    teardowns.pending -= 1;
  }
  if (teardowns.pending > 0 || teardowns.failed.length === 0) return;
  const failed = teardowns.failed.splice(0);
  if (failed.length === 1) throw setupFailure(failed[0]!.err);
  throw new SetupFailed(`${failed.length} teardowns of the layer failed, after every other teardown ran: ${failed.map((one) => `${one.title}: ${messageOf(one.err)}`).join('; ')}`, { cause: new AggregateError(failed.map((one) => one.err)) });
}

export function namedSetup<P, T>(title: string, setup: (project: P) => Promise<T> | T): GlobalSetup<P, T> {
  const named = async (project: P): Promise<T> => {
    const teardown = await asSetup(() => setup(project));
    if (typeof teardown !== 'function') return teardown;
    owed().pending += 1;
    return (() => duringSetupStep(title, () => tornDown(title, teardown as () => unknown))) as T;
  };
  return Object.assign((project: P) => duringSetupStep(title, () => named(project)), { [TITLE]: title });
}

export const setupTitleOf = (setup: unknown): string | undefined =>
  typeof setup === 'function' && TITLE in setup ? (setup as GlobalSetup<unknown, unknown>)[TITLE] : undefined;

export const namingSteps = (reporter: Reporter): Reporter => {
  const entered = new Map<string, Open>();
  const left = (id: string): void => { leave(entered.get(id)); entered.delete(id); };
  return {
    started: (step) => { entered.set(step.id, enter(step.title)); return reporter.started(step); },
    alreadyDone: (step) => reporter.alreadyDone(step),
    line: (step, text) => reporter.line(step, text),
    done: (step) => { left(step.id); return reporter.done(step); },
    failed: (step, failure) => { left(step.id); return reporter.failed(step, failure); },
  };
};
