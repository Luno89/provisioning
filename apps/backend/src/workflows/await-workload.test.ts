import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CheckWorkloadArgs, CheckWorkloadResult } from '../activities/CheckWorkloadActivity.js';

const temporal = vi.hoisted(() => ({ answers: [] as CheckWorkloadResult[], asked: [] as CheckWorkloadArgs[], slept: 0 }));

vi.mock('@temporalio/workflow', () => ({
  proxyActivities: () => ({
    CheckWorkloadActivity: async (args: CheckWorkloadArgs) => {
      temporal.asked.push(args);
      const answer = temporal.answers.shift();
      if (!answer) throw new Error('the check was asked more often than the test answers');
      return answer;
    },
  }),
  sleep: async () => { temporal.slept += 1; },
  log: { info: () => undefined, warn: () => undefined },
}));

const { awaitWorkload } = await import('./await-workload.js');

const ARGS: CheckWorkloadArgs = { name: 'shop', namespace: 'shop-1a2b3c', clusterId: 'machine-desk' };

describe('waiting for an app\'s workload in its deploy', () => {
  beforeEach(() => {
    temporal.answers = [];
    temporal.asked = [];
    temporal.slept = 0;
  });

  it('hands each check the crash tries the one before counted and what the person was last told, and ends unhealthy once a check says so', async () => {
    const once = { 'shop-a (init container setup)': { world: 0, first: 4 } };
    temporal.answers = [
      { health: 'starting', reason: 'shop-a (init container setup) crashed 1 of 3 tries', tries: once },
      { health: 'starting', reason: 'shop-a (init container setup) crashed 2 of 3 tries', tries: once },
      { health: 'unhealthy', reason: 'shop-a (init container setup): CrashLoopBackOff, on 3 tries' },
    ];
    expect(await awaitWorkload(ARGS)).toEqual({ workload: 'unhealthy', workloadReason: 'shop-a (init container setup): CrashLoopBackOff, on 3 tries' });
    expect(temporal.asked).toEqual([
      ARGS,
      { ...ARGS, told: 'shop-a (init container setup) crashed 1 of 3 tries', tries: once },
      { ...ARGS, told: 'shop-a (init container setup) crashed 2 of 3 tries', tries: once },
    ]);
    expect(temporal.slept).toBe(2);
  });

  it('keeps the tries it holds when a check could not read the workload, and ends healthy once it runs', async () => {
    const once = { 'shop-a': { world: 0, first: 2 } };
    temporal.answers = [
      { health: 'starting', reason: 'shop-a crashed 1 of 3 tries', tries: once },
      { health: 'unknown', reason: 'the workload cannot be read yet: connection refused' },
      { health: 'healthy', reason: '' },
    ];
    expect(await awaitWorkload(ARGS)).toEqual({ workload: 'healthy', workloadReason: '' });
    expect(temporal.asked[2]).toEqual({ ...ARGS, told: 'the workload cannot be read yet: connection refused', tries: once });
  });
});
