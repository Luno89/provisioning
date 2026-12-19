import { describe, expect, it, vi } from 'vitest';
import type { Client } from '@temporalio/client';
import { DependencyDownError } from '../platform/index.js';
import { historyGrpcError } from '../platform/testing/grpc-errors.js';
import { mock } from 'vitest-mock-extended';
import { createFrozenWorkActivities, createProjectDeletionActivities, tellingWhenDown, temporalProjectWork, type DeletionTold, type ProjectArchive, type ProjectDeletionDeps, type ProjectRemovalSteps, type ProjectWork } from './DeleteProjectActivities.js';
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

describe('telling root a project is gone, so the people on it lose it', () => {
  const deletionWith = (people: ProjectDeletionDeps['people']) => createProjectDeletionActivities({ work: {} as ProjectWork, removal: mock<ProjectRemovalSteps>(), archive: mock<ProjectArchive>(), told: telling(1).to, people });

  it('tells root which project went, and says root heard', async () => {
    const asked: string[] = [];
    const deletion = deletionWith({ deleted: async (projectId) => { asked.push(projectId); return { ok: true, value: { removed: 2 } }; } });
    expect(await deletion.TellRootProjectDeletedActivity(args)).toEqual({ told: 'root' });
    expect(asked).toEqual(['p1']);
  });

  it('waits on root while it cannot be reached, saying so to the deletion, and stops at a refusal that will not change', async () => {
    const { told, to } = telling(1);
    const down = createProjectDeletionActivities({ work: {} as ProjectWork, removal: mock<ProjectRemovalSteps>(), archive: mock<ProjectArchive>(), told: to, people: { deleted: async () => ({ ok: false, status: 503, error: 'root cannot be reached: ECONNREFUSED' }) } });
    await expect(down.TellRootProjectDeletedActivity(args)).rejects.toBeInstanceOf(DependencyDownError);
    expect(told).toEqual([['down', expect.objectContaining({ step: 'TellRootProjectDeletedActivity', dependency: 'root', reason: 'root cannot be reached: ECONNREFUSED' })]]);
    const refused = deletionWith({ deleted: async () => ({ ok: false, status: 403, error: 'This instance is not who it says' }) });
    await expect(refused.TellRootProjectDeletedActivity(args)).rejects.toMatchObject({ nonRetryable: true, message: 'root refused to hear p1 was deleted: This instance is not who it says' });
  });

  it('has no one to tell on root itself, and says why', async () => {
    expect(await deletionWith({ none: 'root keeps the people of a person\'s Koala, not of its own projects' }).TellRootProjectDeletedActivity(args)).toEqual({ told: 'no-one', why: 'root keeps the people of a person\'s Koala, not of its own projects' });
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
