import { describe, expect, it, vi } from 'vitest';
import type { Client } from '@temporalio/client';
import { DependencyDownError } from '../platform/index.js';
import { historyGrpcError } from '../platform/testing/grpc-errors.js';
import { createFrozenWorkActivities, tellingWhenDown, temporalProjectWork, type DeletionTold, type ProjectWork } from './DeleteProjectActivities.js';
import type { ServiceDown } from '../projects/index.js';

const since = '2026-11-21T10:05:00.000Z';
const args = { projectId: 'p1' };

const telling = (attempt: number) => {
  const told: (['down', ServiceDown] | ['back', string])[] = [];
  const to: DeletionTold = {
    down: async (down) => { told.push(['down', down]); },
    back: async (step) => { told.push(['back', step]); },
    attempt: () => attempt,
  };
  return { told, to };
};

describe('a step of a deletion waiting on a service that is down', () => {
  it('tells the deletion which service is down, since when and why, and still fails so Temporal tries the step again', async () => {
    const { told, to } = telling(1);
    const down = new DependencyDownError('infisical', since, 'it cannot be reached: ECONNREFUSED');
    const steps = tellingWhenDown({ RemoveProjectSecretsActivity: async (_given: typeof args) => { throw down; } }, to);
    await expect(steps.RemoveProjectSecretsActivity(args)).rejects.toBe(down);
    expect(told).toEqual([['down', { step: 'RemoveProjectSecretsActivity', dependency: 'infisical', name: 'Infisical', since, reason: 'it cannot be reached: ECONNREFUSED' }]]);
  });

  it('tells the deletion the step carried on once a later try of it succeeds', async () => {
    const { told, to } = telling(3);
    const steps = tellingWhenDown({ RemoveProjectSecretsActivity: async (_given: typeof args) => ({ workspace: true, readers: 0 }) }, to);
    expect(await steps.RemoveProjectSecretsActivity(args)).toEqual({ workspace: true, readers: 0 });
    expect(told).toEqual([['back', 'RemoveProjectSecretsActivity']]);
  });

  it('tells nothing for a first try that succeeds, or a failure that is not a service being down', async () => {
    const { told, to } = telling(1);
    const steps = tellingWhenDown({
      RemoveProjectSecretsActivity: async (_given: typeof args) => ({ workspace: false, readers: 0 }),
      RemoveProjectRepositoriesActivity: async (_given: typeof args): Promise<string[]> => { throw new Error('Gitea refused: 403'); },
    }, to);
    await steps.RemoveProjectSecretsActivity(args);
    await expect(steps.RemoveProjectRepositoriesActivity(args)).rejects.toThrow('Gitea refused: 403');
    expect(told).toEqual([]);
  });
});

describe('a worker that froze on a project\'s work', () => {
  it('is restarted by the identity the frozen work named, and the deletion hears whether that worker was here to restart', async () => {
    const restarted: string[] = [];
    const frozen = createFrozenWorkActivities({
      work: {} as ProjectWork,
      workers: { restart: async (identity) => { restarted.push(identity); return identity === 'host-worker@desk' ? 'restarted' : 'not-here'; } },
      machines: async () => [],
      machineGone: async () => 'stopped',
    });
    expect(await frozen.RestartWorkerActivity({ worker: 'host-worker@desk' })).toBe('restarted');
    expect(await frozen.RestartWorkerActivity({ worker: 'host-worker@gone' })).toBe('not-here');
    expect(restarted).toEqual(['host-worker@desk', 'host-worker@gone']);
  });

  it('re-opens waiting for project work to close when Temporal retires the connection', async () => {
    const result = vi.fn<() => Promise<unknown>>().mockRejectedValueOnce(historyGrpcError('Connection dropped')).mockResolvedValueOnce({ done: true });
    const client = { workflow: { getHandle: () => ({ result }) } } as unknown as Client;
    const work = temporalProjectWork(async () => client);
    expect(await work.handle('wf-1').result()).toEqual({ done: true });
    expect(result).toHaveBeenCalledTimes(2);
  });
});
