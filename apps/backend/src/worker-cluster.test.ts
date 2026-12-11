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
    const steps = mock<ClusterSteps>({ access });
    const reach = { clusterId: 'machine-desk', kind: 'koala' } as Reach;
    await clusterActivities(steps, mock<ClusterSetup>()).DownloadModelActivity({ clusterId: 'machine-desk', reach, image: 'vllm/vllm-openai:v0.7.2', modelRepo: 'acme/tiny', cacheHostPath: '/var/lib/rancher/vllm-model-cache' });
    expect(access.apply).toHaveBeenCalled();
  });

  it('set up a piece of Koala knowing which attempt Temporal is on and stopping when Temporal cancels it', async () => {
    const access = mock<ClusterAccess>();
    access.own.mockReturnValue({ clusterId: 'machine-desk', kind: 'koala' });
    const heard: string[] = [];
    const setup: ClusterSetup = {
      place: { koalaNamespace: 'nowrinkles', pool: false, dataDir: '/data', crawl4aiToken: 'crawlToken40', qdrantApiKey: 'qdrantKey40' },
      lines: { heard: async (given, change) => { heard.push(`${given.piece} ${change.state}`); } },
      provisioner: mock(),
      appSignIn: mock(),
    };
    const piece: ProvisionPieceRun = { ownerId: 'owner-1', recordId: 'provision-machine-desk~1', target: { kind: 'koala', clusterId: 'machine-desk' }, revision: 3, piece: 'gitea' };
    const activity = new MockActivityEnvironment({ attempt: 2 });
    let handed: AbortSignal | undefined;
    vi.mocked(provisionPlatformService).mockImplementation(async (_steps, _place, _service, _report, _wait, signal) => {
      handed = signal;
      activity.cancel();
    });
    await activity.run(clusterActivities(mock<ClusterSteps>({ access }), setup).ProvisionPieceActivity, piece);
    expect(heard).toEqual(['gitea started']);
    expect(handed?.aborted).toBe(true);
  });
});
