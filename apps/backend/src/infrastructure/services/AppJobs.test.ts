import { WorkflowNotFoundError, type WorkflowClient } from '@temporalio/client';
import { WorkflowExecutionAlreadyStartedError } from '@temporalio/common';
import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { DependencyDownError, type ClusterMetadata, type DeploymentMetadata } from '../../platform/index.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { AppJobs, type AppJobsDeps } from './AppJobs.js';
import { landingStarts } from '../testing/landing-starts.js';
import { containing, matching } from '../../platform/lib/test-matchers.js';

const CLUSTER: ClusterMetadata = { id: 'c1', name: 'desk', machineId: 'desk', status: 'healthy' };
const SHOP: DeploymentMetadata = { id: 'shop1', name: 'shop', clusterId: 'c1', strategy: 'helm', status: 'running', ownerId: 'ann', appType: 'wordpress', deploymentId: 'shop1-stack', generation: 2 };
const DOWN = () => new DependencyDownError('temporal', '2026-12-09T10:00:00.000Z', 'it refused the connection (ECONNREFUSED)');

function jobs(over: Partial<AppJobsDeps> = {}) {
  const db = memoryDatabase();
  const workflow = mock<Pick<WorkflowClient, 'start' | 'getHandle'>>();
  const told: (string | undefined)[] = [];
  let reached = true;
  const service = new AppJobs({
    db,
    client: () => (reached ? { workflow } as never : undefined),
    handOver: async (clusterId) => ({ clusterId, machine: { deviceId: 'desk' } }),
    clusterById: async (id) => (id === 'c1' ? CLUSTER : undefined),
    logDir: '/logs',
    told: (ownerId) => { told.push(ownerId); },
    now: () => new Date('2026-12-09T11:00:00.000Z'),
    ...over,
  });
  const startedIds = () => workflow.start.mock.calls.map(([, options]) => options.workflowId);
  const record = async (id = 'shop1') => (await db.infrastructure.getDeployments()).find((one) => one.id === id);
  return { db, workflow, told, service, startedIds, record, unreach: () => { reached = false; }, reach: () => { reached = true; } };
}

describe('asking for a job on an app', () => {
  it('starts the job under the app\'s next generation, joining one already running with that id, and then names it on the record', async () => {
    const { db, service, workflow, record } = jobs();
    await db.infrastructure.saveDeployment(SHOP);
    const order: string[] = [];
    workflow.start.mockImplementation((async () => { order.push(`start while the record names ${(await record())?.temporalWorkflowId ?? 'nothing'}`); return undefined; }) as never);
    const outcome = await service.ask(SHOP, 'app-resize', { newStorage: { data: '20Gi' } });
    expect(outcome).toMatchObject({ started: 'app-shop1-3' });
    expect(order).toEqual(['start while the record names nothing']);
    expect(workflow.start.mock.calls[0]?.[1]).toMatchObject({ workflowId: 'app-shop1-3', workflowIdConflictPolicy: 'USE_EXISTING', args: [{ storage: { data: '20Gi' }, machine: { deviceId: 'desk' } }] });
    expect(await record()).toMatchObject({ status: 'deploying', temporalWorkflowId: 'app-shop1-3', generation: 3, followedFor: { workflowId: 'app-shop1-3', action: 'app-resize', newStorage: { data: '20Gi' } } });
    expect(await record()).not.toHaveProperty('asked');
  });

  it('keeps the passwords a sync generates for an app that had none, so the next sync hands its stack the same ones', async () => {
    const { db, service, workflow, record } = jobs();
    const shop: DeploymentMetadata = { ...SHOP, appType: 'odoo' };
    await db.infrastructure.saveDeployment(shop);
    await service.ask(shop, 'app-sync-config');
    const kept = await record();
    expect(kept?.odooDbPassword).toMatch(/^[0-9a-f]{48}$/);
    expect(workflow.start.mock.calls[0]?.[1]).toMatchObject({ args: [{ odooDbPassword: kept?.odooDbPassword, odooAdminPassword: kept?.odooAdminPassword }] });
  });

  it('keeps the ask with Temporal\'s state when Temporal does not answer, and leaves the app as it was', async () => {
    const { db, service, workflow, record, told } = jobs();
    await db.infrastructure.saveDeployment(SHOP);
    workflow.start.mockRejectedValue(DOWN());
    const outcome = await service.ask(SHOP, 'app-sync-config');
    expect(outcome).toMatchObject({ waiting: { dependency: 'temporal', since: '2026-12-09T10:00:00.000Z', reason: 'it refused the connection (ECONNREFUSED)' } });
    expect(await record()).toMatchObject({ status: 'running', generation: 2, asked: { action: 'app-sync-config', generation: 3, waiting: { since: '2026-12-09T10:00:00.000Z' } } });
    expect(await record()).not.toHaveProperty('temporalWorkflowId');
    expect(told).toContain('ann');
  });

  it('keeps the app as it was when Temporal refuses the start for good, shows the ask refused with why, and puts it in Needs attention as Koala\'s own fault', async () => {
    const { db, service, workflow, record } = jobs();
    await db.infrastructure.saveDeployment(SHOP);
    workflow.start.mockRejectedValue(Object.assign(new Error('namespace koala-x is not found'), { status: 404 }));
    const outcome = await service.ask(SHOP, 'app-deploy');
    expect(outcome).toMatchObject({ failed: containing('namespace koala-x is not found') });
    expect(await record()).toMatchObject({ status: 'running', asked: { action: 'app-deploy', generation: 3, refused: { why: containing('the deploy could not be started'), at: '2026-12-09T11:00:00.000Z' } } });
    expect(await record()).not.toHaveProperty('failure');
    expect(await db.infrastructure.getWorkFailures('ann')).toEqual([expect.objectContaining({ id: 'refused:app-shop1-3:2026-12-09T11:00:00.000Z', workflowId: 'app-shop1-3', kind: 'deploy', reason: containing('namespace koala-x is not found') })]);
    await service.startAsked();
    expect(workflow.start, 'a refused ask is not started again on its own').toHaveBeenCalledTimes(1);
    workflow.start.mockResolvedValue(undefined as never);
    expect(await service.ask((await record())!, 'app-deploy'), 'asking again tries the refused ask again').toMatchObject({ started: 'app-shop1-3' });
  });

  it('refuses a second job while one runs or waits, with a 409 naming it, and starts nothing', async () => {
    const { db, service, workflow } = jobs();
    const resizing: DeploymentMetadata = { ...SHOP, status: 'deploying', temporalWorkflowId: 'app-shop1-2', followedFor: { workflowId: 'app-shop1-2', action: 'app-resize' } };
    await db.infrastructure.saveDeployment(resizing);
    await expect(service.ask(resizing, 'app-deploy')).rejects.toMatchObject({ status: 409, message: 'shop is already being resized; wait for it or stop it' });
    const waiting: DeploymentMetadata = { ...SHOP, asked: { action: 'app-sync-config', generation: 3, at: 't', logPath: '/l' } };
    await expect(service.ask(waiting, 'app-resize', { newStorage: { data: '1Gi' } })).rejects.toMatchObject({ status: 409, message: 'shop is already being given its new settings; wait for it or stop it' });
    expect(workflow.start).not.toHaveBeenCalled();
  });

  it('starts a waiting ask again when the same job is asked for again, under the same id', async () => {
    const { db, service, workflow, startedIds } = jobs();
    await db.infrastructure.saveDeployment(SHOP);
    workflow.start.mockRejectedValueOnce(DOWN());
    await service.ask(SHOP, 'app-deploy');
    const waiting = (await db.infrastructure.getDeployments())[0]!;
    expect(await service.ask(waiting, 'app-deploy')).toMatchObject({ started: 'app-shop1-3' });
    expect(startedIds()).toEqual(['app-shop1-3', 'app-shop1-3']);
  });

  it.each([
    ['its sign-in alone while that waits', true, true, true],
    ['the settings its owner changed meanwhile too, never losing them to a sign-in that waited', true, false, undefined],
    ['the settings still waiting too, when Koala then finds its sign-in changed', false, true, undefined],
  ])('brings an app up to date with %s', async (_what, first, then, signInOnly) => {
    const { db, service, workflow, record } = jobs();
    await db.infrastructure.saveDeployment(SHOP);
    workflow.start.mockRejectedValueOnce(DOWN());
    await service.ask(SHOP, 'app-sync-config', { signInOnly: first });
    await service.ask((await record())!, 'app-sync-config', { signInOnly: then });
    expect((workflow.start.mock.calls.at(-1)![1].args as unknown as [{ signInOnly?: boolean }])[0].signInOnly).toBe(signInOnly);
  });
});

describe('asks Temporal could not take', () => {
  it('are each started under their own id when asked to, and an ask whose cluster is gone is recorded failed with why', async () => {
    const { db, service, workflow, record, startedIds, unreach, reach } = jobs();
    unreach();
    await db.infrastructure.saveDeployment(SHOP);
    await db.infrastructure.saveDeployment({ ...SHOP, id: 'blog1', name: 'blog', generation: 0 });
    await db.infrastructure.saveDeployment({ ...SHOP, id: 'gone1', name: 'gone', clusterId: 'c9', asked: { action: 'app-resize', generation: 3, at: '2026-12-08T09:00:00.000Z', logPath: '/l', newStorage: { data: '2Gi' } } });
    for (const id of ['shop1', 'blog1']) await service.ask((await record(id))!, id === 'blog1' ? 'app-deploy' : 'app-resize', { newStorage: { data: '2Gi' } });
    expect(await record('shop1')).toMatchObject({ asked: { waiting: { reason: 'this backend has not reached Temporal yet' } } });
    await service.startAsked();
    expect(workflow.start).not.toHaveBeenCalled();
    reach();
    await service.startAsked();
    expect(startedIds().sort()).toEqual(['app-blog1-1', 'app-shop1-3']);
    expect(await record('shop1')).toMatchObject({ status: 'deploying', temporalWorkflowId: 'app-shop1-3' });
    expect(await record('blog1')).toMatchObject({ status: 'deploying', temporalWorkflowId: 'app-blog1-1' });
    expect(await record('gone1')).toMatchObject({ status: 'running', asked: { refused: { why: matching(/^the disk resize asked for at .* could not be started: /) } } });
  });

  it('ends a record left deploying or destroying by a backend that died before its workflow started, saying why, so it does not stay stuck', async () => {
    const { db, service, record, workflow, unreach } = jobs();
    await db.infrastructure.saveDeployment({ ...SHOP, status: 'deploying', temporalWorkflowId: '' });
    await db.infrastructure.saveDeployment({ ...SHOP, id: 'gone1', name: 'gone', status: 'destroying' });
    await db.infrastructure.saveDeployment({ ...SHOP, id: 'blog1', name: 'blog', status: 'deploying', temporalWorkflowId: 'app-blog1-2' });
    await db.infrastructure.saveDeployment({ ...SHOP, id: 'new1', name: 'new', status: 'deploying', asked: { action: 'app-deploy', generation: 1, at: 't', logPath: '/l' } });
    unreach();
    await service.endNeverStarted();
    expect(await record()).toMatchObject({ status: 'failed', failure: 'its workflow never started; deploy again' });
    expect(await record('gone1')).toMatchObject({ status: 'failed', failure: 'its removal never started; remove it again' });
    expect(await record('blog1')).toMatchObject({ status: 'deploying', temporalWorkflowId: 'app-blog1-2' });
    expect(await record('new1'), 'an ask waiting on Temporal is not stuck: it starts when Temporal answers').toMatchObject({ status: 'deploying', asked: { action: 'app-deploy' } });
    expect(workflow.start).not.toHaveBeenCalled();
  });

  it('can be withdrawn: a resize leaves the app as it was, and a new app that never started is gone', async () => {
    const { db, service, workflow, record } = jobs();
    workflow.start.mockRejectedValue(DOWN());
    workflow.getHandle.mockReturnValue({ cancel: async () => { throw new WorkflowNotFoundError('not found', 'app-shop1-3', undefined); } } as never);
    await db.infrastructure.saveDeployment(SHOP);
    await service.ask(SHOP, 'app-resize', { newStorage: { data: '2Gi' } });
    expect(await service.withdraw((await record())!)).toBe('withdrawn');
    expect(workflow.getHandle).toHaveBeenCalledWith('app-shop1-3');
    expect(await record()).toEqual({ ...SHOP, generation: 3 });
    const fresh: DeploymentMetadata = { id: 'new1', name: 'new', clusterId: 'c1', strategy: 'helm', status: 'deploying', ownerId: 'ann', appType: 'wordpress', deploymentId: 'new1-stack' };
    await service.ask(fresh, 'app-deploy');
    await service.withdraw((await record('new1'))!);
    expect(await record('new1')).toBeUndefined();
    expect(await service.withdraw(SHOP)).toBe('nothing-asked');
  });

  it('stops a job that started as its ask was withdrawn, and names nothing', async () => {
    const { db, service, workflow, record } = jobs();
    await db.infrastructure.saveDeployment(SHOP);
    const handle = { cancel: async () => undefined };
    let cancelled = 0;
    handle.cancel = async () => { cancelled += 1; };
    workflow.getHandle.mockReturnValue(handle as never);
    workflow.start.mockImplementation((async () => { await service.withdraw((await record())!); return undefined; }) as never);
    expect(await service.ask(SHOP, 'app-resize', { newStorage: { data: '2Gi' } })).toMatchObject({ failed: 'the disk resize was withdrawn as it started, so it was stopped' });
    expect(cancelled, 'once by the withdraw, and again when its start landed').toBe(2);
    expect(await record()).toEqual({ ...SHOP, generation: 3 });
  });
});

describe('one job per app, whatever else is asked or answered meanwhile', () => {
  const cancelling = (workflow: ReturnType<typeof jobs>['workflow']) => {
    const cancelled: string[] = [];
    workflow.getHandle.mockImplementation(((id: string) => ({ cancel: async () => { cancelled.push(id); } })) as never);
    return cancelled;
  };

  it('never runs a closed job again: a start whose id already ran is named and followed to the end it had', async () => {
    const { db, service, workflow, record } = jobs();
    await db.infrastructure.saveDeployment(SHOP);
    workflow.start.mockRejectedValue(new WorkflowExecutionAlreadyStartedError('Workflow execution already started', 'app-shop1-3', 'executeResizeDiskWorkflow'));
    expect(await service.ask(SHOP, 'app-resize', { newStorage: { data: '20Gi' } })).toMatchObject({ started: 'app-shop1-3' });
    expect(workflow.start.mock.calls[0]?.[1]).toMatchObject({ workflowIdReusePolicy: 'REJECT_DUPLICATE', workflowIdConflictPolicy: 'USE_EXISTING' });
    expect(await record()).toMatchObject({ status: 'deploying', temporalWorkflowId: 'app-shop1-3', followedFor: { action: 'app-resize' } });
  });

  it('refuses a second job while the first is still starting, and stops the first once it lands when a removal withdrew it before Temporal had it', async () => {
    const { db, service, workflow, startedIds } = jobs();
    const { cancelled, atStart, release } = landingStarts(workflow);
    await db.infrastructure.saveDeployment(SHOP);
    const deploying = service.ask(SHOP, 'app-deploy');
    await atStart;
    await expect(service.ask(SHOP, 'app-resize', { newStorage: { data: '1Gi' } })).rejects.toMatchObject({ status: 409 });
    await service.withdraw((await db.infrastructure.getDeployments())[0]!);
    const removing = await service.ask((await db.infrastructure.getDeployments())[0]!, 'app-destroy');
    release();
    expect(await deploying).toMatchObject({ failed: 'the deploy was withdrawn as it started, so it was stopped' });
    expect(removing).toMatchObject({ started: 'app-shop1-4' });
    expect(startedIds()).toEqual(['app-shop1-3', 'app-shop1-4']);
    expect(cancelled, 'the deploy that landed after its withdraw is stopped').toEqual(['app-shop1-3']);
  });

  it('answers a first ask whose app\'s cluster record cannot be read with the database\'s own state, as any route does', async () => {
    const down = new DependencyDownError('mongo', '2026-12-09T10:00:00.000Z', 'it cannot be reached: connection closed');
    const { db, service } = jobs({ clusterById: async () => { throw down; }, dependencies: { failed: (_dependency, error) => error, answered: () => undefined } });
    await db.infrastructure.saveDeployment(SHOP);
    await expect(service.ask(SHOP, 'app-resize', { newStorage: { data: '1Gi' } })).rejects.toBe(down);
  });

  it('says a resume waits for the database, not the cluster, when the cluster\'s record could not be read', async () => {
    const { db, service, record } = jobs({ handOver: async () => { throw Object.assign(new Error('connection 3 to 127.0.0.1:27017 closed'), { name: 'MongoNetworkError' }); } });
    await db.infrastructure.saveDeployment({ ...SHOP, asked: { action: 'app-resize', generation: 3, at: 't', logPath: '/l', newStorage: { data: '2Gi' } } });
    await service.startAsked();
    expect(await record()).toMatchObject({ asked: { waiting: { dependency: 'mongo' } } });
  });

  it('withdrawing an ask stops the job it may have started and moves the app past its id, so the next ask never joins it', async () => {
    const { db, service, workflow, startedIds } = jobs();
    const cancelled = cancelling(workflow);
    await db.infrastructure.saveDeployment({ ...SHOP, asked: { action: 'app-resize', generation: 3, at: 't', logPath: '/l', newStorage: { data: '2Gi' } } });
    await service.withdraw((await db.infrastructure.getDeployments())[0]!);
    expect(cancelled).toEqual(['app-shop1-3']);
    await service.ask((await db.infrastructure.getDeployments())[0]!, 'app-sync-config');
    expect(startedIds()).toEqual(['app-shop1-4']);
  });

  it('does not stop a job another request named while a resume was on its way to it', async () => {
    const { db, service, workflow, record } = jobs();
    const cancelled = cancelling(workflow);
    const waiting: DeploymentMetadata = { ...SHOP, asked: { action: 'app-deploy', generation: 3, at: 't', logPath: '/l', waiting: { dependency: 'temporal', name: 'Temporal', since: 't', reason: 'r' } } };
    await db.infrastructure.saveDeployment(waiting);
    workflow.start.mockImplementation((async () => {
      const { asked: _asked, ...named } = waiting;
      await db.infrastructure.saveDeployment({ ...named, status: 'deploying', temporalWorkflowId: 'app-shop1-3', generation: 3 });
      return undefined;
    }) as never);
    await service.startAsked();
    expect(cancelled).toEqual([]);
    expect(await record()).toMatchObject({ status: 'deploying', temporalWorkflowId: 'app-shop1-3' });
  });

  it('starts nothing for an ask a live request already started between the resume\'s read and its turn', async () => {
    const { db, service, workflow, startedIds } = jobs();
    for (const id of ['a1', 'b1']) await db.infrastructure.saveDeployment({ ...SHOP, id, name: id, asked: { action: 'app-deploy', generation: 3, at: 't', logPath: '/l' } });
    workflow.start.mockImplementation((async (_type: unknown, options: { workflowId: string }) => {
      if (options.workflowId === 'app-a1-3') {
        const b = (await db.infrastructure.getDeployments()).find((one) => one.id === 'b1')!;
        const { asked: _asked, ...named } = b;
        await db.infrastructure.saveDeployment({ ...named, status: 'deploying', temporalWorkflowId: 'app-b1-3', generation: 3 });
      }
      return undefined;
    }) as never);
    await service.startAsked();
    expect(startedIds()).toEqual(['app-a1-3']);
  });

  it('keeps an ask waiting, naming what it waits on, when what its start needs does not answer for now', async () => {
    const { db, service, record } = jobs({ handOver: async () => { throw Object.assign(new Error('connect ECONNREFUSED 10.0.0.2:6443'), { code: 'ECONNREFUSED' }); } });
    await db.infrastructure.saveDeployment({ ...SHOP, asked: { action: 'app-resize', generation: 3, at: 't', logPath: '/l', newStorage: { data: '2Gi' } } });
    await service.startAsked();
    expect(await record()).toMatchObject({ status: 'running', asked: { action: 'app-resize', waiting: { dependency: 'cluster', reason: 'it refused the connection (ECONNREFUSED)' } } });
  });

  it('tells the dependency layer the database failed when the started job could not be named, so the ask is named again when it answers', async () => {
    const failedFor: string[] = [];
    const { db, service, workflow } = jobs({ dependencies: { failed: (dependency, error) => { failedFor.push(dependency); return error; }, answered: () => undefined } });
    await db.infrastructure.saveDeployment(SHOP);
    let writes = 0;
    const save = db.infrastructure.saveDeployment.bind(db.infrastructure);
    db.infrastructure.saveDeployment = async (dep) => { writes += 1; if (writes === 2) throw Object.assign(new Error('connection 3 to 127.0.0.1:27017 closed'), { name: 'MongoNetworkError' }); return save(dep); };
    workflow.start.mockResolvedValue(undefined as never);
    await expect(service.ask(SHOP, 'app-deploy')).rejects.toThrow('closed');
    expect(failedFor).toEqual(['mongo']);
  });

  it('starts every other ask when one of them cannot be read or written, and says which failed', async () => {
    const { db, service, workflow, startedIds } = jobs();
    for (const id of ['a1', 'b1']) await db.infrastructure.saveDeployment({ ...SHOP, id, name: id, asked: { action: 'app-deploy', generation: 3, at: 't', logPath: '/l' } });
    workflow.start.mockImplementation((async (_type: unknown, options: { workflowId: string }) => { if (options.workflowId === 'app-a1-3') throw new Error('the payload codec refused'); return undefined; }) as never);
    const save = db.infrastructure.saveDeployment.bind(db.infrastructure);
    db.infrastructure.saveDeployment = async (dep) => { if (dep.id === 'a1') throw new Error('a1 could not be written'); return save(dep); };
    await expect(service.startAsked()).rejects.toThrow('a1');
    expect(startedIds()).toContain('app-b1-3');
  });
});

