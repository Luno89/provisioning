import type { WorkflowClient } from '@temporalio/client';
import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { DependencyDownError, type ClusterMetadata, type DeploymentMetadata } from '../../platform/index.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { AppJobs, type AppJobsDeps } from './AppJobs.js';
import { containing, matching } from '../../platform/lib/test-matchers.js';

const CLUSTER: ClusterMetadata = { id: 'c1', name: 'desk', provider: 'machine', machineId: 'desk', status: 'healthy' };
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

  it('records the app failed with why when Temporal refuses the start for good', async () => {
    const { db, service, workflow, record } = jobs();
    await db.infrastructure.saveDeployment(SHOP);
    workflow.start.mockRejectedValue(Object.assign(new Error('namespace koala-x is not found'), { status: 404 }));
    const outcome = await service.ask(SHOP, 'app-deploy');
    expect(outcome).toMatchObject({ failed: containing('namespace koala-x is not found') });
    expect(await record()).toMatchObject({ status: 'failed', failure: containing('the deploy could not be started') });
    expect(await record()).not.toHaveProperty('asked');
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
    expect(await record('gone1')).toMatchObject({ status: 'failed', failure: matching(/^the disk resize asked for at .* could not be started: /) });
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
    await db.infrastructure.saveDeployment(SHOP);
    await service.ask(SHOP, 'app-resize', { newStorage: { data: '2Gi' } });
    expect(await service.withdraw((await record())!)).toBe('withdrawn');
    expect(await record()).toEqual(SHOP);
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
    expect(cancelled).toBe(1);
    expect(await record()).toEqual(SHOP);
  });
});
