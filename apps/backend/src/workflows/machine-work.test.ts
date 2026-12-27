import { beforeEach, describe, expect, it, vi } from 'vitest';
import { activityFailed, argsOf, cancelled, ran, resetTemporal, temporal, untilCancelled } from './testing/workflow-api.js';
import type { ProvisionPieceInput } from '../infrastructure/index.js';
import type { SyncConfigArgs } from '../activities/SyncConfigActivity.js';

vi.mock('@temporalio/workflow', async () => (await import('./testing/workflow-api.js')).workflowApi);

const { whileMachineThere, MACHINE_REMOVAL_ENDS_WORK } = await import('./machine-cluster.js');
const { ProvisionPieceWorkflow } = await import('./ProvisionPieceWorkflow.js');
const { executeResizeDiskWorkflow, RESIZE_THROUGH_SYNC_PATCH } = await import('./SyncConfigWorkflow.js');

const DESK = { deviceId: 'desk-1', name: 'desk' };

beforeEach(() => {
  resetTemporal();
  temporal.answers = {
    AwaitMachineRemovedActivity: () => untilCancelled(),
    MachineClusterActivity: (op: { kind: string }) => (op.kind === 'start' ? { state: 'running', kubeconfig: 'apiVersion: v1' } : { state: 'stopped' }),
    EngineMachineClusterStartedActivity: () => undefined,
    EngineMachineClusterIdleActivity: () => true,
    EngineMachineClusterStoppedActivity: () => undefined,
  };
});

describe('work that waits on a person\'s machine', () => {
  it('answers what the work answered while the machine stays, and stops watching for its removal', async () => {
    expect(await whileMachineThere(DESK, async () => 'done')).toBe('done');
    expect(argsOf('AwaitMachineRemovedActivity')).toEqual({ deviceId: 'desk-1' });
    expect(temporal.cancelled).toBe(1);
  });

  it('ends, naming the machine, the moment the machine is removed, and the work it waited on is cancelled', async () => {
    temporal.answers.AwaitMachineRemovedActivity = () => undefined;
    let work: Promise<never> | undefined;
    const ended = await whileMachineThere(DESK, () => { work = untilCancelled(); return work; }).catch((err: unknown) => err);
    expect(ended).toMatchObject({ type: 'MachineRemoved', nonRetryable: true, message: 'desk was removed, so what waited for it ends' });
    await expect(work).rejects.toMatchObject({ name: 'CancelledFailure' });
    temporal.answers.AwaitMachineRemovedActivity = () => undefined;
    await expect(whileMachineThere({ deviceId: 'desk-2' }, () => untilCancelled())).rejects.toThrow('the machine desk-2 was removed, so what waited for it ends');
  });

  it('runs the work alone in a run a release before machine removal started', async () => {
    temporal.unpatched.add(MACHINE_REMOVAL_ENDS_WORK);
    expect(await whileMachineThere(DESK, async () => 'done')).toBe('done');
    expect(ran()).toEqual([]);
  });
});

describe('setting up a piece of Koala\'s platform', () => {
  const PIECE = { ownerId: 'u1', recordId: 'r1', revision: 3, piece: 'searxng' } as const;
  const ON_KOALA = { ...PIECE, target: { kind: 'koala', clusterId: 'machine-dev1' } } as ProvisionPieceInput;
  const ON_DESK = { ...PIECE, target: { kind: 'machine', clusterId: 'machine-desk', machine: 'desk', deviceId: 'desk-1' } } as ProvisionPieceInput;

  it('applies the piece on Koala\'s own cluster with nothing to start', async () => {
    temporal.answers.ProvisionPieceActivity = () => undefined;
    expect(await ProvisionPieceWorkflow(ON_KOALA)).toEqual({ ok: true });
    expect(ran()).toEqual(['ProvisionPieceActivity']);
  });

  it('starts the machine\'s cluster for the piece, applies it with that cluster\'s kubeconfig, and stops the cluster once idle', async () => {
    temporal.answers.ProvisionPieceActivity = () => undefined;
    expect(await ProvisionPieceWorkflow(ON_DESK)).toEqual({ ok: true });
    expect(ran().filter((step) => step !== 'AwaitMachineRemovedActivity')).toEqual(['MachineClusterActivity', 'EngineMachineClusterStartedActivity', 'ProvisionPieceActivity', 'EngineMachineClusterIdleActivity', 'MachineClusterActivity', 'EngineMachineClusterStoppedActivity']);
    expect(argsOf('ProvisionPieceActivity')).toMatchObject({ piece: 'searxng', kubeconfig: 'apiVersion: v1' });
    expect(temporal.called.find((call) => call.activity === 'MachineClusterActivity')?.taskQueue).toBe('device-desk-1');
  });

  it('answers why the piece failed rather than failing, still stopping the machine\'s cluster once idle', async () => {
    temporal.answers.ProvisionPieceActivity = () => { throw activityFailed('helm upgrade searxng: timed out waiting for the condition'); };
    expect(await ProvisionPieceWorkflow(ON_DESK)).toEqual({ ok: false, why: 'helm upgrade searxng: timed out waiting for the condition' });
    expect(ran()).toContain('EngineMachineClusterStoppedActivity');
  });

  it('answers that its machine was removed, and goes on being cancelled when it is', async () => {
    temporal.answers.AwaitMachineRemovedActivity = () => undefined;
    temporal.answers.ProvisionPieceActivity = () => untilCancelled();
    temporal.answers.MachineClusterActivity = (op: { kind: string }) => (op.kind === 'start' ? untilCancelled() : { state: 'stopped' });
    expect(await ProvisionPieceWorkflow(ON_DESK)).toEqual({ ok: false, why: 'desk was removed, so what waited for it ends' });
    temporal.answers.ProvisionPieceActivity = () => { throw cancelled(); };
    await expect(ProvisionPieceWorkflow(ON_KOALA)).rejects.toMatchObject({ name: 'CancelledFailure' });
  });
});

describe('resizing an app\'s disk', () => {
  const RESIZE: SyncConfigArgs = { name: 'shop', namespace: 'shop-1a2b3c', clusterId: 'machine-desk', clusterName: 'desk', strategy: 'native', appType: 'jellyfin', storage: { '/media': '20Gi' }, growing: { '/media': '20Gi' }, logFile: '/logs/shop.log', deploymentId: 'shop1a2b', deploymentRecordId: 'shop', machine: DESK };

  beforeEach(() => {
    temporal.answers.EnsureAppSignInActivity = () => ({ bundle: { env: [], afterReady: [] } });
    temporal.answers.SyncConfigActivity = () => ({ status: 'synced', msg: 'resized', namespace: 'shop-1a2b3c' });
    temporal.answers.CheckWorkloadActivity = () => ({ health: 'healthy', reason: '' });
  });

  it('starts the machine\'s cluster, applies the app again there as a settings change does, with its sign-in and the new size, and says how the app came back', async () => {
    expect(await executeResizeDiskWorkflow(RESIZE)).toEqual({ status: 'synced', msg: 'resized', namespace: 'shop-1a2b3c', workload: 'healthy', workloadReason: '' });
    expect(argsOf('SyncConfigActivity')).toMatchObject({ storage: { '/media': '20Gi' }, signInBundle: { env: [], afterReady: [] }, reach: { clusterId: 'machine-desk', kind: 'machine', kubeconfig: 'apiVersion: v1' } });
    expect(argsOf('CheckWorkloadActivity')).toMatchObject({ name: 'shop', namespace: 'shop-1a2b3c', reach: { kind: 'machine' } });
    expect(ran()).toContain('AwaitMachineRemovedActivity');
  });

  it('resizes on a cluster handed by its reach with no machine to start or watch', async () => {
    const { machine: _machine, ...reached } = RESIZE;
    await executeResizeDiskWorkflow({ ...reached, reach: { clusterId: 'machine-dev1', kind: 'koala' } });
    expect(ran()).toEqual(['EnsureAppSignInActivity', 'SyncConfigActivity', 'CheckWorkloadActivity']);
  });

  it('hands a resize asked of an earlier Koala, which never said which disk grows, to the step that says to ask again, never applying the app as if it had grown', async () => {
    temporal.answers.ResizeDiskActivity = () => { throw activityFailed('shop was not resized: ask for it again'); };
    const { machine: _machine, growing: _growing, ...reached } = RESIZE;
    await expect(executeResizeDiskWorkflow({ ...reached, reach: { clusterId: 'machine-dev1', kind: 'koala' } })).rejects.toThrow();
    expect(ran()).toEqual(['ResizeDiskActivity']);
  });

  it('replays a resize begun before it went through the settings change as it ran, on the step it scheduled then', async () => {
    temporal.unpatched.add(RESIZE_THROUGH_SYNC_PATCH);
    temporal.answers.ResizeDiskActivity = () => ({ status: 'resize_complete', msg: 'Disk resize requested for shop' });
    const { machine: _machine, ...reached } = RESIZE;
    expect(await executeResizeDiskWorkflow({ ...reached, reach: { clusterId: 'machine-dev1', kind: 'koala' } }))
      .toEqual({ status: 'resize_complete', msg: 'Disk resize requested for shop', workload: 'healthy', workloadReason: '' });
    expect(ran()).toEqual(['ResizeDiskActivity', 'CheckWorkloadActivity']);
  });
});
