import { records } from './testing/recorded-database.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WorkflowClient } from '@temporalio/client';
import { beforeEach, describe, expect, it } from 'vitest';
import { mock, type MockProxy } from 'vitest-mock-extended';
import type { ClusterAccess, ClusterService, InfrastructureService, Reach, RenderedApp } from '../infrastructure/index.js';
import { JELLYFIN_SPEC, type StoredAppSpec } from '../infrastructure/lib/app-spec.js';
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
  wordpressDbPassword: 'wp-db', wordpressDbRootPassword: 'wp-root',
  verdaccioUpstream: 'https://registry.npmjs.org/', verdaccioStorage: '9Gi',
  gitappEnv: 'GITHUB_TOKEN=abc', webuiEnableWebSearch: false, webuiWebSearchEngine: 'brave', webuiWebSearchApiKey: 'brave-key',
  immichGpu: 'amd',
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
  const db = records.db!;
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

async function askedOfTheBridge({ db, cluster }: Placed, ask: (bridge: TemporalBridge) => Promise<unknown>): Promise<Record<string, unknown>> {
  const clusterAccess = mock<ClusterAccess>();
  clusterAccess.handOver.mockResolvedValue({ clusterId: DESK.clusterId, reach: DESK });
  const clusterService = mock<ClusterService>();
  Object.assign(clusterService, { access: clusterAccess });
  clusterService.isKoalasCluster.calledWith('machine-desk').mockReturnValue(true);
  clusterService.ownCluster.mockResolvedValue(cluster as never);
  return handedToTheWorkflow(async (workflow) => {
    const bridge = new TemporalBridge(db, testDataDir(), undefined, KEY, clusterService);
    bridge.client = mock({ workflow }) as never;
    await ask(bridge);
  });
}

const synced = (at: Placed) => askedOfTheBridge(at, (bridge) => bridge.syncConfig(at.app.id));
const resized = async (app: DeploymentMetadata, storage: Record<string, string>) => askedOfTheBridge(await placed(app), (bridge) => bridge.resizeDisk(app.id, storage));

const FILMS: DeploymentMetadata = {
  id: 'films', name: 'films', namespace: 'films-4d5e6f', clusterId: 'machine-desk', ownerId: 'ann', strategy: 'native', appType: 'jellyfin',
  status: 'running', deploymentId: 'films4d5e', storage: { '/media': '20Gi' },
};
const JELLYFIN: StoredAppSpec = { id: 'jellyfin', spec: JELLYFIN_SPEC, builtIn: true, createdAt: '2026-12-20T00:00:00.000Z', updatedAt: '2026-12-20T00:00:00.000Z' };

const claimSizes = (env: Record<string, string>) => (JSON.parse(env.APP_SPEC_JSON!) as RenderedApp).pvcs.map((pvc) => (pvc.spec as { resources: { requests: { storage: string } } }).resources.requests.storage);

function machineHolds(claims: Record<string, { size: string; storageClass: string }>, classesThatGrow: string[]): void {
  const answered = access.kubectl.getMockImplementation()!;
  access.kubectl.mockImplementation(async (target, args) => {
    if (args[0] === 'get' && args[1] === 'pvc') {
      return JSON.stringify({ items: Object.entries(claims).map(([name, held]) => ({ kind: 'PersistentVolumeClaim', metadata: { name, namespace: args[3] }, spec: { storageClassName: held.storageClass, resources: { requests: { storage: held.size } } } })) });
    }
    if (args[0] === 'get' && args[1] === 'deployments') return JSON.stringify({ items: [] });
    if (args[0] === 'get' && args[1] === 'storageclass') return JSON.stringify({ metadata: { name: args[2] }, ...(classesThatGrow.includes(args[2]!) ? { allowVolumeExpansion: true } : {}) });
    return answered(target, args);
  });
}

const stackInputs = () => infra.deploy.mock.calls.find(([stack]) => stack.startsWith('app-'))![1]!.env as Record<string, string>;

beforeEach(async () => {
  records.db = memoryDatabase();
  await records.db.infrastructure.saveCluster(CLUSTER);
  await records.db.infrastructure.saveDeploymentInfo(APP);
  await records.db.infrastructure.saveDeploymentInfo(FILMS);
  await records.db.infrastructure.saveAppSpec(JELLYFIN);
  access = mock<ClusterAccess>();
  infra = mock<InfrastructureService>();
  answerAsACluster(access);
  infra.deploy.mockResolvedValue({ stdout: '', logFile: LOG });
});

describe('restarting an app whose config was synced', () => {
  const deployment = (name: string, image: string) => ({ metadata: { name }, spec: { replicas: 1, template: { spec: { containers: [{ name, image }] } } } });

  it('restarts what applying it left as it was, and leaves alone what applying it already rolled out or made, so nothing goes away twice', async () => {
    let there = [deployment('blog', 'wordpress:6'), deployment('blog-db', 'mariadb:11')];
    const answered = access.kubectl.getMockImplementation()!;
    access.kubectl.mockImplementation(async (target, args) => (args.join(' ') === 'get deployments -n blog-1a2b3c -o json' ? JSON.stringify({ items: there }) : answered(target, args)));
    infra.deploy.mockImplementation(async () => {
      there = [deployment('blog', 'wordpress:6.8'), deployment('blog-db', 'mariadb:11'), deployment('blog-cache', 'valkey:8')];
      return { stdout: '', logFile: LOG };
    });
    const restarts = () => access.kubectl.mock.calls.map(([, args]) => args).filter((args) => args[0] === 'rollout');

    await SyncConfigActivity(await synced(await placed()) as unknown as SyncConfigArgs, steps());
    expect(restarts()).toEqual([['rollout', 'restart', 'deployment/blog-db', '-n', 'blog-1a2b3c']]);

    there = [deployment('blog', 'wordpress:6')];
    infra.deploy.mockImplementation(async () => {
      there = [deployment('blog', 'wordpress:6.8')];
      return { stdout: '', logFile: LOG };
    });
    access.kubectl.mockClear();
    await SyncConfigActivity({ ...await synced({ ...(await placed({ ...APP, asked: undefined })) }) } as unknown as SyncConfigArgs, steps());
    expect(restarts()).toEqual([]);
  });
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

  it('keeps Immich\'s photo recognition on the GPU its owner picked, on deploy and sync alike', async () => {
    const r9700 = { vendor: 'amd' as const, model: 'AMD Radeon AI PRO R9700', memoryMiB: 32624, resource: 'amd.com/gpu-ai-pro-r9700', count: 2, runtime: true };
    const photos: DeploymentMetadata = { id: 'photos', name: 'photos', namespace: 'photos-1a2b3c', clusterId: 'machine-desk', ownerId: 'ann', strategy: 'native', appType: 'immich', immichGpu: 'amd', status: 'running', deploymentId: 'photos1a', storage: {} };
    const { onDeploy, onSync } = await deployThenSync(await placed(photos, { ...CLUSTER, gpus: [r9700], gpuProblems: [] }));
    for (const env of [onDeploy, onSync]) expect(env).toMatchObject({ IMMICH_GPU: 'amd', IMMICH_GPU_RESOURCE: 'amd.com/gpu-ai-pro-r9700' });
  });

  it('gives Immich\'s GPU back once its owner picks the CPU in its settings, on that sync and on every one after', async () => {
    const r9700 = { vendor: 'amd' as const, model: 'AMD Radeon AI PRO R9700', memoryMiB: 32624, resource: 'amd.com/gpu-ai-pro-r9700', count: 2, runtime: true };
    const photos: DeploymentMetadata = { id: 'photos', name: 'photos', namespace: 'photos-1a2b3c', clusterId: 'machine-desk', ownerId: 'ann', strategy: 'native', appType: 'immich', immichGpu: 'amd', gpuResource: 'amd.com/gpu-ai-pro-r9700', status: 'running', deploymentId: 'photos1a', storage: {} };
    const at = await placed(photos, { ...CLUSTER, gpus: [r9700], gpuProblems: [] });
    const args = await askedOfTheBridge(at, (bridge) => bridge.updateConfigAndSync('photos', { immichGpu: 'none', gpuResource: '' }));
    await SyncConfigActivity(args as unknown as SyncConfigArgs, steps());
    expect(stackInputs()).toMatchObject({ IMMICH_GPU: 'none', IMMICH_GPU_RESOURCE: '' });
    expect((await at.db.infrastructure.getDeployments()).find((one) => one.id === 'photos')).toMatchObject({ immichGpu: 'none', gpuResource: '' });
  });

  it.each([
    ['given its new settings', (at: Placed) => synced(at)],
    ['grown a disk', (at: Placed) => resized(at.app, { library: '200Gi' })],
  ])('keeps the photo recognition of an Immich nobody picked a GPU for on the CPU when it is %s, taking none of the machine\'s free ones', async (_how, ask) => {
    const r9700 = { vendor: 'amd' as const, model: 'AMD Radeon AI PRO R9700', memoryMiB: 32624, resource: 'amd.com/gpu-ai-pro-r9700', count: 2, runtime: true };
    const photos: DeploymentMetadata = { id: 'photos', name: 'photos', namespace: 'photos-1a2b3c', clusterId: 'machine-desk', ownerId: 'ann', strategy: 'native', appType: 'immich', status: 'running', deploymentId: 'photos1a', storage: {} };
    const at = await placed(photos, { ...CLUSTER, gpus: [r9700], gpuProblems: [] });
    await SyncConfigActivity(await ask(at) as unknown as SyncConfigArgs, steps());
    expect(stackInputs()).toMatchObject({ IMMICH_GPU: 'none', IMMICH_GPU_RESOURCE: '' });
    expect((await at.db.infrastructure.getDeployments()).find((one) => one.id === 'photos')?.immichGpu).toBe('none');
  });
});

describe('the disks of an app deployed from its spec', () => {
  it('are made at the sizes its spec gives, and at a size the person grew one to', async () => {
    await DeployAppActivity(await deployed(await placed(FILMS)) as unknown as DeployAppArgs, steps());
    expect(claimSizes(stackInputs())).toEqual(['2Gi', '2Gi', '20Gi']);
  });

  it('grow when the person resizes one: the app is applied again from its spec, the new size on its disk and everything else as a deploy hands it', async () => {
    machineHolds({ 'jellyfin-data-2-pvc': { size: '20Gi', storageClass: 'longhorn' } }, ['longhorn']);
    await DeployAppActivity(await deployed(await placed(FILMS)) as unknown as DeployAppArgs, steps());
    const onDeploy = stackInputs();
    infra.deploy.mockClear();
    await SyncConfigActivity(await resized(FILMS, { '/media': '50Gi' }) as unknown as SyncConfigArgs, steps());
    const onResize = stackInputs();
    expect(claimSizes(onResize)).toEqual(['2Gi', '2Gi', '50Gi']);
    const { APP_SPEC_JSON: _deployedSpec, ...deployedRest } = onDeploy;
    const { APP_SPEC_JSON: _resizedSpec, ...resizedRest } = onResize;
    expect(resizedRest).toEqual(deployedRest);
  });

  it('are refused, saying why and applying nothing, when the machine\'s storage class does not let a volume grow', async () => {
    machineHolds({ 'jellyfin-data-2-pvc': { size: '20Gi', storageClass: 'local-path' } }, []);
    await expect(SyncConfigActivity(await resized(FILMS, { '/media': '50Gi' }) as unknown as SyncConfigArgs, steps()))
      .rejects.toThrow('/media of films stays 20Gi: desk keeps it on the storage class local-path, which does not let a volume grow');
    expect(infra.deploy).not.toHaveBeenCalled();
  });

  it('are refused, applying nothing, when the size asked is below what the machine holds', async () => {
    machineHolds({ 'jellyfin-data-2-pvc': { size: '30Gi', storageClass: 'longhorn' } }, ['longhorn']);
    await expect(SyncConfigActivity(await resized(FILMS, { '/media': '25Gi' }) as unknown as SyncConfigArgs, steps()))
      .rejects.toThrow('/media of films holds 30Gi on desk, and a volume can only grow: give 30Gi or more');
    expect(infra.deploy).not.toHaveBeenCalled();
  });

  it('stay at the sizes the machine holds when anything else about the app changes, whatever its record says', async () => {
    machineHolds({ 'jellyfin-data-pvc': { size: '7Gi', storageClass: 'local-path' }, 'jellyfin-data-2-pvc': { size: '5Gi', storageClass: 'local-path' } }, []);
    await SyncConfigActivity(await synced(await placed(FILMS)) as unknown as SyncConfigArgs, steps());
    expect(claimSizes(stackInputs())).toEqual(['7Gi', '2Gi', '5Gi']);
    infra.deploy.mockClear();
    await DeployAppActivity(await deployed(await placed(FILMS)) as unknown as DeployAppArgs, steps());
    expect(claimSizes(stackInputs())).toEqual(['7Gi', '2Gi', '5Gi']);
  });

  it('grow one at a time: a disk not asked for stays as the machine holds it, even on a class that lets it grow', async () => {
    machineHolds({ 'jellyfin-data-pvc': { size: '7Gi', storageClass: 'longhorn' }, 'jellyfin-data-2-pvc': { size: '20Gi', storageClass: 'longhorn' } }, ['longhorn']);
    await SyncConfigActivity(await resized(FILMS, { '/media': '50Gi' }) as unknown as SyncConfigArgs, steps());
    expect(claimSizes(stackInputs())).toEqual(['7Gi', '2Gi', '50Gi']);
  });

  it('are never deleted: an app holding a disk its spec no longer makes is refused, naming the disk, and nothing is applied', async () => {
    machineHolds({ 'jellyfin-media-pvc': { size: '40Gi', storageClass: 'local-path' }, 'jellyfin-config-pvc': { size: '2Gi', storageClass: 'local-path' } }, []);
    await expect(SyncConfigActivity(await synced(await placed(FILMS)) as unknown as SyncConfigArgs, steps())).rejects.toMatchObject({
      type: 'DiskWouldBeLost',
      message: 'films keeps jellyfin-media-pvc, jellyfin-config-pvc on desk, which its spec no longer makes, and applying it would delete what is on them, so nothing was changed: copy what you need off them, then remove films and deploy it anew',
    });
    expect(infra.deploy).not.toHaveBeenCalled();
  });

  it('keep the passwords the app already has on its machine when it is applied again', async () => {
    await records.db!.infrastructure.saveAppSpec({ ...JELLYFIN, spec: { ...JELLYFIN_SPEC, env: [{ name: 'DB_PASSWORD', fromSecret: 'db_password', generate: 'password' }] } });
    const answered = access.kubectl.getMockImplementation()!;
    access.kubectl.mockImplementation(async (target, args) => (args[0] === 'get' && args[1] === 'secret' && args[2] === 'jellyfin-secret'
      ? JSON.stringify({ data: { db_password: Buffer.from('held-by-its-clients').toString('base64') } })
      : answered(target, args)));
    await SyncConfigActivity(await synced(await placed(FILMS)) as unknown as SyncConfigArgs, steps());
    expect((JSON.parse(stackInputs().APP_SPEC_JSON!) as RenderedApp).secret?.data).toEqual({ db_password: 'held-by-its-clients' });
  });
});

describe('the sign-in an app deployed from its spec keeps for itself', () => {
  const secretsMade = async (): Promise<Record<string, string>> => {
    infra.deploy.mockClear();
    await DeployAppActivity(await deployed(await placed(FILMS)) as unknown as DeployAppArgs, steps());
    return (JSON.parse(stackInputs().APP_SPEC_JSON!) as RenderedApp).secret!.data;
  };

  it('is the user koala, with passwords of its own nobody could guess', async () => {
    await records.db!.infrastructure.saveAppSpec({ ...JELLYFIN, spec: { ...JELLYFIN_SPEC, env: [
      { name: 'DB_USER', fromSecret: 'db_user', generate: 'username' },
      { name: 'DB_PASSWORD', fromSecret: 'db_password', generate: 'password' },
      { name: 'ADMIN_PASSWORD', fromSecret: 'admin_password', generate: 'password' },
    ] } });
    const [first, second] = [await secretsMade(), await secretsMade()];
    expect([first.db_user, second.db_user]).toEqual(['koala', 'koala']);
    const passwords = [first, second].flatMap((made) => [made.db_password, made.admin_password]);
    for (const password of passwords) expect(password).toMatch(/^[0-9a-f]{48}$/);
    expect(new Set(passwords).size, 'no two are the same').toBe(4);
  });
});

describe('the disks of an app Koala deploys natively with its own construct', () => {
  const app = (id: string, appType: string, storage: Record<string, string>): DeploymentMetadata => ({
    id, name: id, namespace: `${id}-1a2b3c`, clusterId: 'machine-desk', ownerId: 'ann', strategy: 'native', appType, status: 'running', deploymentId: `${id}1a2b`, storage,
  });

  it('are refused, saying why and applying nothing, when Odoo\'s database is asked to grow on a storage class that does not let a volume grow', async () => {
    const shop = app('shop', 'odoo', { db: '2Gi' });
    await records.db!.infrastructure.saveDeploymentInfo(shop);
    machineHolds({ 'odoo-pg-pvc': { size: '2Gi', storageClass: 'local-path' } }, []);
    await expect(SyncConfigActivity(await resized(shop, { db: '10Gi' }) as unknown as SyncConfigArgs, steps()))
      .rejects.toMatchObject({ type: 'VolumeCannotChange', message: 'db of shop stays 2Gi: desk keeps it on the storage class local-path, which does not let a volume grow' });
    expect(infra.deploy).not.toHaveBeenCalled();
  });

  it('stay at the sizes the machine holds when anything else about the app changes, whatever its record says', async () => {
    const cloud = app('cloud', 'nextcloud', { db: '20Gi' });
    machineHolds({ 'nextcloud-db-pvc': { size: '2Gi', storageClass: 'local-path' }, 'nextcloud-web-pvc': { size: '40Gi', storageClass: 'local-path' } }, []);
    await SyncConfigActivity(await synced(await placed(cloud)) as unknown as SyncConfigArgs, steps());
    expect(stackInputs()).toMatchObject({ STORAGE_DB: '2Gi', STORAGE_WEB: '40Gi' });
  });

  it('are checked for an app only its construct deploys, even when its record names a chart', async () => {
    const shop: DeploymentMetadata = { ...app('shop', 'odoo', {}), strategy: 'helm' };
    machineHolds({ 'odoo-pg-pvc': { size: '2Gi', storageClass: 'local-path' } }, []);
    await expect(SyncConfigActivity(await resized(shop, { db: '10Gi' }) as unknown as SyncConfigArgs, steps())).rejects.toMatchObject({ type: 'VolumeCannotChange' });
    expect(infra.deploy).not.toHaveBeenCalled();
  });

  it('are checked by the claim each construct makes:WordPress\'s and Nextcloud\'s databases and Nextcloud\'s files, and Palworld\'s world', async () => {
    const cases = [
      { dep: app('blog', 'wordpress', {}), asked: { db: '1Gi' }, refusal: 'db of blog holds 2Gi on desk, and a volume can only grow: give 2Gi or more', claims: { 'wordpress-db-pvc': '2Gi' } },
      { dep: app('cloud', 'nextcloud', {}), asked: { web: '5Gi' }, refusal: 'web of cloud holds 10Gi on desk, and a volume can only grow: give 10Gi or more', claims: { 'nextcloud-db-pvc': '2Gi', 'nextcloud-web-pvc': '10Gi' } },
      { dep: app('world', 'palworld', {}), asked: { data: '30Gi' }, refusal: 'data of world stays 20Gi: desk keeps it on the storage class local-path, which does not let a volume grow', claims: { 'palworld-data': '20Gi' } },
    ];
    for (const { dep, asked, refusal, claims } of cases) {
      await records.db!.infrastructure.saveDeploymentInfo(dep);
      machineHolds(Object.fromEntries(Object.entries(claims).map(([claim, size]) => [claim, { size, storageClass: 'local-path' }])), []);
      await expect(SyncConfigActivity(await resized(dep, asked) as unknown as SyncConfigArgs, steps()), dep.appType).rejects.toThrow(refusal);
    }
    expect(infra.deploy).not.toHaveBeenCalled();
  });
});

describe('the disks of WordPress deployed from its chart', () => {
  const blog = (storage: Record<string, string>): DeploymentMetadata => ({
    id: 'blog', name: 'blog', namespace: 'blog-1a2b3c', clusterId: 'machine-desk', ownerId: 'ann', strategy: 'helm', appType: 'wordpress', status: 'running', deploymentId: 'blog1a2b', storage,
  });
  const holds = (storageClass: string, growing: string[]) => machineHolds({ wordpress: { size: '10Gi', storageClass }, 'data-wordpress-mariadb-0': { size: '8Gi', storageClass } }, growing);

  it('are refused, saying why and applying nothing, when the machine\'s storage class does not let a volume grow', async () => {
    await records.db!.infrastructure.saveDeploymentInfo(blog({}));
    holds('local-path', []);
    await expect(SyncConfigActivity(await resized(blog({}), { web: '20Gi' }) as unknown as SyncConfigArgs, steps()))
      .rejects.toMatchObject({ type: 'VolumeCannotChange', message: 'web of blog stays 10Gi: desk keeps it on the storage class local-path, which does not let a volume grow' });
    expect(infra.deploy).not.toHaveBeenCalled();
  });

  it('are refused for its database on any storage class, since the chart fixes that size as it makes it, and its files still grow', async () => {
    await records.db!.infrastructure.saveDeploymentInfo(blog({}));
    holds('longhorn', ['longhorn']);
    await expect(SyncConfigActivity(await resized(blog({}), { db: '20Gi' }) as unknown as SyncConfigArgs, steps()))
      .rejects.toMatchObject({ type: 'VolumeCannotChange', message: expect.stringContaining('db of blog stays 8Gi') as string });
    expect(infra.deploy).not.toHaveBeenCalled();
    await SyncConfigActivity(await resized(blog({}), { web: '20Gi' }) as unknown as SyncConfigArgs, steps());
    expect(stackInputs()).toMatchObject({ STORAGE_DB: '8Gi', STORAGE_WEB: '20Gi' });
  });

  it('stay at the sizes the machine holds when anything else about the app changes, whatever its record says', async () => {
    holds('local-path', []);
    await SyncConfigActivity(await synced(await placed(blog({ db: '50Gi' }))) as unknown as SyncConfigArgs, steps());
    expect(stackInputs()).toMatchObject({ STORAGE_DB: '8Gi', STORAGE_WEB: '10Gi' });
  });

  it('are left to the chart to size when none is made yet and no one chose a size', async () => {
    machineHolds({}, []);
    await SyncConfigActivity(await synced(await placed(blog({}))) as unknown as SyncConfigArgs, steps());
    expect(stackInputs()).not.toHaveProperty('STORAGE_DB');
    expect(stackInputs()).not.toHaveProperty('STORAGE_WEB');
  });
});

describe('the disks of Immich, which Koala deploys with its own construct', () => {
  const PHOTOS: DeploymentMetadata = {
    id: 'photos', name: 'photos', namespace: 'photos-7a8b9c', clusterId: 'machine-desk', ownerId: 'ann', strategy: 'native', appType: 'immich',
    status: 'running', deploymentId: 'photos7a8', storage: { library: '40Gi' },
  };
  beforeEach(async () => { await records.db!.infrastructure.saveDeploymentInfo(PHOTOS); });

  it('grow when the person resizes one, the construct told the photos\' size and the database\'s', async () => {
    machineHolds({ 'immich-library-pvc': { size: '40Gi', storageClass: 'longhorn' }, 'immich-database-pvc': { size: '5Gi', storageClass: 'longhorn' } }, ['longhorn']);
    await SyncConfigActivity(await resized(PHOTOS, { db: '8Gi' }) as unknown as SyncConfigArgs, steps());
    expect(stackInputs()).toMatchObject({ STORAGE_LIBRARY: '40Gi', STORAGE_DB: '8Gi' });
  });

  it('are refused, saying why and applying nothing, when the machine\'s storage class does not let a volume grow', async () => {
    machineHolds({ 'immich-library-pvc': { size: '40Gi', storageClass: 'local-path' }, 'immich-database-pvc': { size: '5Gi', storageClass: 'local-path' } }, []);
    await expect(SyncConfigActivity(await resized(PHOTOS, { db: '8Gi' }) as unknown as SyncConfigArgs, steps()))
      .rejects.toThrow('db of photos stays 5Gi: desk keeps it on the storage class local-path, which does not let a volume grow');
    expect(infra.deploy).not.toHaveBeenCalled();
  });

  it('are refused, applying nothing, when the size asked is below what the machine holds', async () => {
    machineHolds({ 'immich-library-pvc': { size: '60Gi', storageClass: 'longhorn' }, 'immich-database-pvc': { size: '5Gi', storageClass: 'longhorn' } }, ['longhorn']);
    await expect(SyncConfigActivity(await resized(PHOTOS, { library: '50Gi' }) as unknown as SyncConfigArgs, steps()))
      .rejects.toThrow('library of photos holds 60Gi on desk, and a volume can only grow: give 60Gi or more');
    expect(infra.deploy).not.toHaveBeenCalled();
  });
});
