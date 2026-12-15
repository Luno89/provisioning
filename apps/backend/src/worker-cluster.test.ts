import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { MockActivityEnvironment } from '@temporalio/testing';
import type { ClusterSteps } from './activities/cluster-steps.js';
import { provisionPlatformService } from './activities/platform-provision.js';
import type { ProvisionPieceRun } from './activities/ProvisionPieceActivity.js';
import type { ClusterAccess, Reach } from './infrastructure/index.js';
import { clusterActivities, type ClusterSetup } from './worker-cluster.js';

vi.mock('./activities/platform-provision.js', () => ({ provisionPlatformService: vi.fn() }));

describe('the activities the cluster worker serves', () => {
  it('are each called by Temporal with their arguments alone, the worker supplying what else they need', () => {
    const taking = Object.entries(clusterActivities(mock<ClusterSteps>(), mock<ClusterSetup>())).filter(([, activity]) => activity.length > 1).map(([name]) => name);
    expect(taking).toEqual([]);
  });

  it('download a model through the worker\'s own way to the cluster', async () => {
    const access = mock<ClusterAccess>();
    access.apply.mockResolvedValue('');
    access.kubectl.mockImplementation(async (_target, args) => (args.includes('jsonpath={.status.succeeded}|{.status.failed}') ? '1|' : ''));
    access.follow.mockImplementation(async (_target, _args, heard) => {
      heard(`koala-download-progress ${JSON.stringify({ done: 7, total: 7, file: '', t: 1 })}\n`);
      return { pid: 1, stop: () => undefined, exited: new Promise(() => undefined), ended: new Promise(() => undefined) };
    });
    const startups = mock<ClusterSetup['startups']>();
    startups.tell.mockResolvedValue(undefined);
    const steps = mock<ClusterSteps>({ access });
    const reach = { clusterId: 'machine-desk', kind: 'koala' } as Reach;
    await clusterActivities(steps, mock<ClusterSetup>({ startups })).DownloadModelActivity({ clusterId: 'machine-desk', deploymentRecordId: 'record-1', reach, image: 'vllm/vllm-openai:v0.7.2', modelRepo: 'acme/tiny', cacheHostPath: '/var/lib/rancher/vllm-model-cache' });
    expect(access.apply).toHaveBeenCalled();
    expect(startups.tell).toHaveBeenCalledWith('record-1', { phase: 'downloading', download: { done: 7, total: 7, file: '', bytesPerSecond: 0, stalled: false } });
  });

  it('tell a model server\'s start on its app\'s record through the worker\'s own way to the records', async () => {
    const access = mock<ClusterAccess>();
    access.kubectl.mockImplementation(async (_target, args) => (args[0] === 'logs'
      ? 'Starting to load model m\n'
      : JSON.stringify({ items: [
        { kind: 'Deployment', metadata: { name: 'chat-vllm', generation: 1, annotations: { 'deployment.kubernetes.io/revision': '1' } }, spec: { replicas: 1 }, status: { observedGeneration: 1, replicas: 1, updatedReplicas: 1, availableReplicas: 0 } },
        { kind: 'ReplicaSet', metadata: { name: 'chat-vllm-1', annotations: { 'deployment.kubernetes.io/revision': '1' }, ownerReferences: [{ kind: 'Deployment', name: 'chat-vllm' }] } },
        { kind: 'Pod', metadata: { name: 'chat-vllm-1-a', ownerReferences: [{ kind: 'ReplicaSet', name: 'chat-vllm-1' }] }, status: { phase: 'Running', containerStatuses: [{ name: 'vllm', ready: false, restartCount: 0, state: { running: {} } }] } },
      ] })));
    const startups = mock<ClusterSetup['startups']>();
    startups.tell.mockResolvedValue(undefined);
    const reach = { clusterId: 'machine-desk', kind: 'koala' } as Reach;
    await clusterActivities(mock<ClusterSteps>({ access }), mock<ClusterSetup>({ startups })).CheckWorkloadActivity({ name: 'chat', namespace: 'chat', clusterId: 'machine-desk', reach, appType: 'vllm', deploymentRecordId: 'record-1' });
    expect(startups.tell).toHaveBeenCalledWith('record-1', { phase: 'loading-weights' });
  });

  it('make, apply and revoke an app\'s sign-in through the worker\'s own sign-in at root', async () => {
    const appSignIn = mock<ClusterSetup['appSignIn']>();
    appSignIn.ensure.mockResolvedValue({ waiting: 'sign-in through Koala is set up once the app has an address' });
    const activities = clusterActivities(mock<ClusterSteps>(), mock<ClusterSetup>({ appSignIn }));
    const bundle = { secretName: 'odoo-sign-in', secretData: {}, env: [], mounts: [], afterReady: [{ kind: 'exec' as const, container: 'odoo', command: ['koala-sign-in-setup'] }] };

    expect(await activities.EnsureAppSignInActivity({ deploymentRecordId: 'dep-1' })).toEqual({});
    await activities.ApplyAppSignInActivity({ deploymentRecordId: 'dep-1', namespace: 'shop-1a2b3c', clusterId: 'machine-desk', bundle, notUp: 'shop-a: CrashLoopBackOff' });
    await activities.RevokeAppClientsActivity({ deploymentRecordId: 'dep-1' });

    expect(appSignIn.recordApplied.mock.calls).toEqual([
      ['dep-1', { status: 'waiting', why: 'sign-in through Koala is set up once the app has an address' }],
      ['dep-1', { status: 'failed', error: 'the app did not come up, so sign-in was not set up in it: shop-a: CrashLoopBackOff' }],
    ]);
    expect(appSignIn.revoke).toHaveBeenCalledWith('dep-1');
  });

  it('set up a piece of Koala knowing which attempt Temporal is on and stopping when Temporal cancels it', async () => {
    const access = mock<ClusterAccess>();
    access.own.mockReturnValue({ clusterId: 'machine-desk', kind: 'koala' });
    const heard: string[] = [];
    const setup: ClusterSetup = {
      place: { koalaNamespace: 'nowrinkles', pool: false, dataDir: '/data', crawl4aiToken: 'crawlToken40', qdrantApiKey: 'qdrantKey40' },
      gpuReports: mock(),
      lines: { heard: async (given, change) => { heard.push(`${given.piece} ${change.state}`); } },
      provisioner: mock(),
      appSignIn: mock(),
      startups: mock(),
    };
    const piece: ProvisionPieceRun = { ownerId: 'owner-1', recordId: 'provision-machine-desk~1', target: { kind: 'koala', clusterId: 'machine-desk' }, revision: 3, piece: 'gitea' };
    const activity = new MockActivityEnvironment({ attempt: 2 });
    let handed: AbortSignal | undefined;
    vi.mocked(provisionPlatformService).mockImplementation(async (_steps, _place, _service, _report, signal) => {
      handed = signal;
      activity.cancel();
    });
    await activity.run(clusterActivities(mock<ClusterSteps>({ access }), setup).ProvisionPieceActivity, piece);
    expect(heard).toEqual(['gitea started']);
    expect(handed?.aborted).toBe(true);
  });
});
