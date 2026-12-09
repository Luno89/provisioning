import type { Reporter } from '@koala/provision';

const STEP = Symbol.for('koala.globalSetupStep');

type Holder = Record<typeof STEP, string | undefined>;

export const inSetupStep = (title: string | undefined): void => { (globalThis as unknown as Holder)[STEP] = title; };

export const setupStepNow = (): string | undefined => (globalThis as unknown as Holder)[STEP];

export const namingSteps = (reporter: Reporter): Reporter => ({
  started: (step) => { inSetupStep(step.title); return reporter.started(step); },
  alreadyDone: (step) => reporter.alreadyDone(step),
  line: (step, text) => reporter.line(step, text),
  done: (step) => { inSetupStep(undefined); return reporter.done(step); },
  failed: (step, failure) => { inSetupStep(undefined); return reporter.failed(step, failure); },
});
