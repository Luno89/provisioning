import { describe, expect, it } from 'vitest';
import { memoryReporter } from '../testing/memory-reporter.js';
import { stepFailureOf } from '../testing/step-failure.js';
import { serviceStep, type Provider, type ServiceContext } from './service.js';
import { wipeSteps } from './steps.js';

const immediate: ServiceContext = { probing: { pace: { after: async () => undefined } } };

const endedProvider = (why: string | undefined): Provider<ServiceContext> => ({
  running: async () => ({ done: true }),
  start: async () => undefined,
  ended: async () => why,
});

describe('a service as a step', () => {
  it('says its service ended, and why, as its provider says, and nothing while it runs', async () => {
    const quiet = { line: () => undefined };
    expect(await serviceStep({ id: 'temporal', title: 'Temporal', provider: endedProvider('temporal was killed by SIGKILL'), answers: async () => ({ done: true }) }).ended?.(immediate, quiet)).toBe('temporal was killed by SIGKILL');
    expect(await serviceStep({ id: 'temporal', title: 'Temporal', provider: endedProvider(undefined), answers: async () => ({ done: true }) }).ended?.(immediate, quiet)).toBeUndefined();
  });

  it('ends a wipe waiting on what it took once its service has ended, saying why', async () => {
    const step = {
      ...serviceStep({ id: 'temporal', title: 'Temporal', provider: endedProvider('temporal was killed by SIGKILL'), answers: async () => ({ done: true }) }),
      wipe: async () => undefined,
      gone: async () => ({ done: false as const, why: 'default is deleted, and Temporal\'s deleter has not finished with it' }),
    };
    const failure = await stepFailureOf(wipeSteps([step], immediate, memoryReporter(), {}));
    expect(failure.why).toBe('wiping it failed: what was wiped from Temporal to be gone: temporal was killed by SIGKILL (default is deleted, and Temporal\'s deleter has not finished with it)');
  });
});
