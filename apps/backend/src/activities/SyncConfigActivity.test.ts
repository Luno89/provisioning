import { records } from './testing/recorded-database.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WorkflowClient } from '@temporalio/client';
import { beforeEach, describe, expect, it } from 'vitest';
import { mock, type MockProxy } from 'vitest-mock-extended';
import type { ClusterAccess, ClusterService, InfrastructureService, Reach } from '../infrastructure/index.js';
import { startAppDeploy } from '../infrastructure/services/AppDeploy.js';
import { appDeployDepsFor } from '../infrastructure/testing/app-deploy-deps.js';
import { TemporalBridge } from '../infrastructure/services/TemporalBridge.js';
import type { AppSettings, ClusterMetadata, DeploymentMetadata } from '../platform/index.js';
import { memoryDatabase } from '../platform/testing/memory-database.js';
import { testDataDir } from '../platform/testing/data-dir.js';
import type { ToolCallParsers } from '../models/index.js';
import type { DeployAppArgs } from './DeployAppActivity.js';
import type { SyncConfigArgs } from './SyncConfigActivity.js';
import { answerAsACluster, stepsOn } from './testing/answering-cluster.js';

const { DeployAppActivity } = await import('./DeployAppActivity.js');
const { SyncConfigActivity } = await import('./SyncConfigActivity.js');

const KEY = 'sync-config-activity-test-key-of-32-chars';
const DESK: Reach = { clusterId: 'machine-desk', kind: 'machine', kubeconfig: 'apiVersion: v1\nkind: Config\n' };
const CLUSTER: ClusterMetadata = { id: 'machine-desk', name: 'desk', machineId: 'desk', status: 'healthy', ownerId: 'ann', capacity: { cpuCores: 16, ramGb: 64 } };
const LOG = join(mkdtempSync(join(tmpdir(), 'sync-config-')), 'run.log');

const EVERY_SETTING = {
  vllmModel: 'org/vllm-model', vllmGpuCount: 2, vllmGpuVendor: 'amd', vllmCachePvc: 'vllm-cache', vllmHfToken: 'vllm-token',
  vllmMaxModelLen: 8192, vllmGpuMemUtil: 0.85, vllmExtraArgs: '--seed 7', vllmToolCallingEnabled: true, vllmToolCallParser: 'hermes',
  vllmServedModelName: 'served', vllmMaxNumSeqs: 12, vllmDtype: 'half', vllmEnablePrefixCaching: true,
  tabbyModel: 'org/tabby-model', tabbyRevision: 'rev-1', tabbyGpuCount: 3, tabbyHfToken: 'tabby-token', tabbyCachePvc: 'tabby-cache',
  tabbyImageTag: 'tabby-tag', tabbyCacheMode: 'Q6', tabbyMaxSeqLen: 16384, tabbyMaxBatchSize: 5, tabbyReasoning: true,
  tabbyToolFormat: 'harmony', tabbyInlineModelLoading: true, tabbyDisableAuth: false, tabbyMemoryLimit: '40G', tabbyShmSize: '8Gi',
  tabbyCpuLimit: '6', tabbyExtraEnv: 'A=1',
  radianceModel: 'org/radiance-model', radianceFile: 'radiance-model-iq8r.rad', radianceGpuCount: 1, radianceHfToken: 'radiance-token', radianceCachePvc: 'radiance-cache',
  radianceMaxModelLen: 65536, radianceKvCacheDtype: 'i8', radianceMaxNumSeqs: 8, radianceApiKey: 'radiance-api-key',
  searxngSecretKey: 'searxng-key', searxngEngines: 'duckduckgo', crawl4aiApiToken: 'crawl-token', crawl4aiMemoryLimit: '3Gi', crawl4aiShmSize: '1Gi',
  nextcloudAdminPassword: 'nc-admin', nextcloudDbPassword: 'nc-db',
  nextcloudDbRootPassword: 'nc-root', odooDbPassword: 'odoo-db', odooAdminPassword: 'odoo-admin', hermesDashboardPassword: 'hermes-password',
  verdaccioUpstream: 'https://registry.npmjs.org/', verdaccioStorage: '9Gi',
  gitappEnv: 'GITHUB_TOKEN=abc', webuiEnableWebSearch: false, webuiWebSearchEngine: 'brave', webuiWebSearchApiKey: 'brave-key',
  appSettings: { theme: 'dark' },
} satisfies Required<AppSettings>;

const APP: DeploymentMetadata = {
  id: 'blog', name: 'blog', namespace: 'blog-1a2b3c', clusterId: 'machine-desk', ownerId: 'ann', strategy: 'native', appType: 'wordpress',
  status: 'running', deploymentId: 'blog1a2b', webRepo: 'library/wordpress', webTag: '6', storage: {}, ...EVERY_SETTING,
};

let access: MockProxy<ClusterAccess>;
let infra: MockProxy<InfrastructureService>;

const steps = () => stepsOn(access, infra, KEY);

async function handedToTheWorkflow(start: (workflow: MockProxy<Pick<WorkflowClient, 'start' | 'getHandle'>>) => Promise<unknown>): Promise<Record<string, unknown>> {
  const workflow = mock<Pick<WorkflowClient, 'start' | 'getHandle'>>();
  workflow.start.mockResolvedValue(mock<Awaited<ReturnType<WorkflowClient['start']>>>());
  workflow.getHandle.mockReturnValue(mock<ReturnType<WorkflowClient['getHandle']>>({ result: () => new Promise(() => undefined) }));
  await start(workflow);
  const [, options] = workflow.start.mock.calls.at(-1)!;
  return { ...(options.args as [Record<string, unknown>])[0], logFile: LOG };
}

interface Placed { db: ReturnType<typeof memoryDatabase>; app: DeploymentMetadata; cluster: ClusterMetadata }

async function placed(app: DeploymentMetadata = APP, cluster: ClusterMetadata = CLUSTER): Promise<Placed> {
  const db = memoryDatabase();
  await db.infrastructure.saveCluster(cluster);
  await db.infrastructure.saveDeploymentInfo(app);
  return { db, app, cluster };
}

async function deployed({ db, app, cluster }: Placed): Promise<Record<string, unknown>> {
  return handedToTheWorkflow((workflow) => startAppDeploy(appDeployDepsFor({
    db, client: () => ({ workflow }) as never, masterKey: KEY, logDir: testDataDir(),
    clusterById: async (id) => (id === cluster.id ? cluster : undefined),
    handOver: async (clusterId) => ({ clusterId, reach: DESK }),
    toolCalling: mock<Pick<ToolCallParsers, 'decide' | 'pick'>>(),
  }), { id: app.id, clusterId: app.clusterId }, 'ann'));
}

async function synced({ db, app, cluster }: Placed): Promise<Record<string, unknown>> {
  const clusterAccess = mock<ClusterAccess>();
  clusterAccess.handOver.mockResolvedValue({ clusterId: DESK.clusterId, reach: DESK });
  const clusterService = mock<ClusterService>();
  Object.assign(clusterService, { access: clusterAccess });
  clusterService.isKoalasCluster.calledWith('machine-desk').mockReturnValue(true);
  clusterService.ownCluster.mockResolvedValue(cluster as never);
  return handedToTheWorkflow(async (workflow) => {
    const bridge = new TemporalBridge(db, testDataDir(), undefined, KEY, clusterService);
    bridge.client = mock({ workflow }) as never;
    await bridge.syncConfig(app.id);
  });
}

const stackInputs = () => infra.deploy.mock.calls.find(([stack]) => stack.startsWith('app-'))![1]!.env as Record<string, string>;

beforeEach(async () => {
  records.db = memoryDatabase();
  await records.db.infrastructure.saveCluster(CLUSTER);
  access = mock<ClusterAccess>();
  infra = mock<InfrastructureService>();
  answerAsACluster(access);
  infra.deploy.mockResolvedValue({ stdout: '', logFile: LOG });
});

describe('a config sync of an app', () => {
  const deployThenSync = async (at: Placed): Promise<{ onDeploy: Record<string, string>; onSync: Record<string, string> }> => {
    await DeployAppActivity(await deployed(at) as unknown as DeployAppArgs, steps());
    const onDeploy = stackInputs();
    infra.deploy.mockClear();
    const left = (await at.db.infrastructure.getDeployments()).find((one) => one.id === at.app.id)!;
    const finished = await placed({ ...left, asked: undefined, followedFor: undefined, status: 'running' }, at.cluster);
    await SyncConfigActivity(await synced(finished) as unknown as SyncConfigArgs, steps());
    return { onDeploy, onSync: stackInputs() };
  };

  it('hands the app\'s stack every setting a deploy of the same app hands it', async () => {
    const { onDeploy, onSync } = await deployThenSync(await placed());
    const dropped = Object.keys(onDeploy).filter((name) => onSync[name] !== onDeploy[name]);
    expect(dropped, `a sync hands the stack these differently from a deploy: ${dropped.map((name) => `${name} (deploy ${JSON.stringify(onDeploy[name])}, sync ${JSON.stringify(onSync[name])})`).join(', ')}`).toEqual([]);
    expect(onSync).toEqual(onDeploy);
  });

  it('keeps Immich\'s machine learning on the GPU its deploy decided from the machine\'s report, on deploy and sync alike', async () => {
    const r9700 = { vendor: 'amd' as const, model: 'AMD Radeon AI PRO R9700', memoryMiB: 32624, resource: 'amd.com/gpu-ai-pro-r9700', count: 2, runtime: true };
    const photos: DeploymentMetadata = { id: 'photos', name: 'photos', namespace: 'photos-1a2b3c', clusterId: 'machine-desk', ownerId: 'ann', strategy: 'native', appType: 'immich', status: 'running', deploymentId: 'photos1a', storage: {} };
    const { onDeploy, onSync } = await deployThenSync(await placed(photos, { ...CLUSTER, gpus: [r9700], gpuProblems: [] }));
    for (const env of [onDeploy, onSync]) expect(env).toMatchObject({ IMMICH_ML_DEVICE: 'rocm', IMMICH_ML_GPU_RESOURCE: 'amd.com/gpu-ai-pro-r9700' });
  });
});
