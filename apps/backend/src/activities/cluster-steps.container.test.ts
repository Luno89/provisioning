import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { mkdtempSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApplicationFailure } from '@temporalio/common';
import { createDatabase, nodeProcesses, nodeStreams } from '../platform/index.js';
import { ClusterAccess, startedMachine, type Reach } from '../infrastructure/index.js';
import { applyWatched, CannotRollOut } from './watched-apply.js';
import { readyGpus } from './machine-gpus.js';
import { DownloadModelActivity } from './DownloadModelActivity.js';
import { startHuggingFaceStandIn, STAND_IN_IMAGE, type HuggingFaceStandIn } from '../infrastructure/testing/hugging-face-stand-in.js';
import { InfrastructureService, terraformPlacesFor } from '../infrastructure/services/InfrastructureService.js';
import { InfisicalService } from '../infrastructure/services/InfisicalService.js';
import { GiteaService } from '../projects/services/GiteaService.js';
import { privateCluster } from '../infrastructure/testing/private-cluster.js';
import { podsRefused } from '../infrastructure/testing/no-pods.js';
import { KUBE_TOOLS } from '@koala/provision';
import { ODOO_PROJECT_APP } from '../releases/index.js';
import { CheckWorkloadActivity } from './CheckWorkloadActivity.js';
import type { ClusterSteps } from './cluster-steps.js';
import type { StartupTold } from './startup-told.js';
import { DestroyAppActivity } from './DestroyAppActivity.js';
import { SyncConfigActivity } from './SyncConfigActivity.js';
import { mongoTarget } from '../platform/lib/mongo-target.js';
import { testDataDir } from '../platform/testing/data-dir.js';

const REPO = path.resolve(import.meta.dirname, '../../../../');
const CDKTF = path.join(REPO, 'packages', 'cdktf-infra');
const k3s = await privateCluster(import.meta.filename);

const access = new ClusterAccess({
  here: { koalaMachineId: 'dev1', root: false },
  folder: mkdtempSync(path.join(tmpdir(), 'koala-cluster-steps-')),
  processes: nodeProcesses,
  streams: nodeStreams,
  tools: KUBE_TOOLS,
  serviceAccount: k3s.account,
});
const KOALA: Reach = access.own();
const DESK: Reach = startedMachine('machine-desk', k3s.admin);
const exists = async (reach: Reach, namespace: string) => (await access.kubectl(reach, ['get', 'namespace', namespace, '--ignore-not-found', '-o', 'name'])).trim() !== '';

let root: string;
let steps: ClusterSteps;

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'koala-cluster-steps-cdktf-'));
  const cdktfDir = path.join(root, 'app');
  const runsDir = path.join(root, 'runs');
  await mkdir(cdktfDir, { recursive: true });
  await mkdir(runsDir, { recursive: true });
  await symlink(path.join(REPO, 'node_modules'), path.join(cdktfDir, 'node_modules'));
  const cdktf = createRequire(path.join(CDKTF, 'package.json')).resolve('cdktf');
  await writeFile(path.join(cdktfDir, 'cdktf.json'), JSON.stringify({ language: 'typescript', app: `${path.join(REPO, 'node_modules', '.bin', 'tsx')} app.ts`, sendCrashReports: 'false', terraformProviders: [] }));
  await writeFile(path.join(cdktfDir, 'app.ts'), [
    `import { App, TerraformStack } from ${JSON.stringify(cdktf)};`,
    `import { K8sProviderService } from ${JSON.stringify(path.join(CDKTF, 'lib', 'k8s-provider-service.ts'))};`,
    `import { Namespace } from ${JSON.stringify(path.join(CDKTF, '.gen', 'providers', 'kubernetes', 'namespace', 'index.ts'))};`,
    `import { DeploymentV1 } from ${JSON.stringify(path.join(CDKTF, '.gen', 'providers', 'kubernetes', 'deployment-v1', 'index.ts'))};`,
    `import { keepState } from ${JSON.stringify(path.join(CDKTF, 'lib', 'state.ts'))};`,
    'const app = new App();',
    'const stack = new TerraformStack(app, `app-${process.env.CLUSTER_NAME}-${process.env.DEPLOYMENT_ID}`);',
    'K8sProviderService.fromEnv(stack);',
    'const ns = new Namespace(stack, "ns", { metadata: { name: process.env.DEPLOYMENT_NAME!, labels: { app: process.env.APP_TYPE ?? "none" } } });',
    'if (process.env.STUCK_IMAGE) new DeploymentV1(stack, "stuck", { dependsOn: [ns], waitForRollout: true, metadata: { name: "stuck", namespace: process.env.DEPLOYMENT_NAME! }, spec: { selector: { matchLabels: { app: "stuck" } }, template: { metadata: { labels: { app: "stuck" } }, spec: { container: [{ name: "stuck", image: process.env.STUCK_IMAGE }] } } } });',
    'if (process.env.APP_TYPE) new DeploymentV1(stack, "app", { dependsOn: [ns], waitForRollout: false, metadata: { name: "app", namespace: process.env.DEPLOYMENT_NAME! }, spec: { replicas: "0", selector: { matchLabels: { app: "app" } }, template: { metadata: { labels: { app: "app" } }, spec: { container: [{ name: "app", image: "registry.k8s.io/pause:3.9" }] } } } });',
    'keepState(app, process.env);',
    'app.synth();',
    '',
  ].join('\n'));
  const records = createDatabase({ mongo: mongoTarget(process.env), dataKey: 'integration-key' });
  await records.init();
  await records.infrastructure.saveDeploymentInfo({ id: 'books', name: 'books', clusterId: KOALA.clusterId, ownerId: 'ann', strategy: 'native', appType: 'audiobookshelf', status: 'running' });
  await records.infrastructure.saveDeploymentInfo({ id: 'notes', name: 'notes', clusterId: DESK.clusterId, ownerId: 'ann', strategy: 'native', appType: 'papra', status: 'running' });
  await records.close();
  steps = { access, infra: new InfrastructureService({ cdktfDir, stateDir: path.join(root, 'state'), logDir: path.join(root, 'logs'), runsDir, mirrorDir: terraformPlacesFor({ kind: 'local' }, root).mirrorDir, home: { kind: 'local', dir: path.join(root, 'state') } }), gitea: new GiteaService('integration-key' as never, { none: 'the apps these tests deploy are not built in Gitea' }, { dataDir: testDataDir() }), infisical: new InfisicalService('integration-key' as never, { none: 'the apps these tests deploy keep no secrets in Infisical' }, testDataDir()), database: { mongo: mongoTarget(process.env), dataKey: 'integration-key' }, machineMetricsUrl: { off: 'these tests deploy to no other machine' }, edgeFrom: { off: 'these tests deploy to no other machine' } };
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
  await k3s.stop();
});

describe('cluster steps against a real k3s, through ClusterAccess', () => {
  it('reads a workload through the cluster it was handed, and says when the cluster refuses to make its pods', async () => {
    await access.kubectl(DESK, ['create', 'namespace', 'quota-shop']);
    await podsRefused((args, input) => access.kubectl(DESK, args, input), 'quota-shop');
    await access.kubectl(DESK, ['create', 'deployment', 'shop', '-n', 'quota-shop', '--image=registry.k8s.io/pause:3.9']);
    const check = () => CheckWorkloadActivity({ name: 'shop', namespace: 'quota-shop', clusterId: DESK.clusterId, reach: DESK }, steps);
    let read = await check();
    while (read.health === 'starting') read = await check();
    expect(read.health).toBe('unhealthy');
    expect(read.reason).toContain('exceeded quota');
  });

  it('reads the app\'s services and their endpoint slices through the cluster it was handed, and says when a service of the rolled-out app selects none of its workloads', async () => {
    await access.kubectl(DESK, ['create', 'namespace', 'unserved-shop']);
    await access.kubectl(DESK, ['create', 'deployment', 'shop', '-n', 'unserved-shop', '--replicas=0', '--image=registry.k8s.io/pause:3.9']);
    await access.kubectl(DESK, ['create', 'service', 'clusterip', 'shop-web', '-n', 'unserved-shop', '--tcp=80']);
    const check = () => CheckWorkloadActivity({ name: 'shop', namespace: 'unserved-shop', clusterId: DESK.clusterId, reach: DESK }, steps);
    let read = await check();
    while (read.health === 'starting') read = await check();
    expect(read).toEqual({ health: 'unhealthy', reason: 'service/shop-web selects none of the app\'s workloads (app=shop-web), so nothing can serve it' });
  });

  it('says a workload could not be read when the machine it was handed answers nowhere', async () => {
    const nowhere = startedMachine('machine-gone', k3s.admin.replace(/server: https:\/\/\S+/, 'server: https://127.0.0.1:1'));
    const read = await CheckWorkloadActivity({ name: 'shop', clusterId: 'machine-gone', reach: nowhere }, steps);
    expect(read.health).toBe('unknown');
    expect(read.reason).toContain('127.0.0.1:1');
  });

  it('removes an Odoo release and its namespace on the cluster it was handed', async () => {
    await access.kubectl(DESK, ['create', 'namespace', 'odoo-shop']);
    await DestroyAppActivity({ name: 'shop', namespace: 'odoo-shop', deploymentId: 'shop', clusterId: DESK.clusterId, clusterName: 'desk', strategy: 'native', appType: ODOO_PROJECT_APP, logFile: path.join(root, 'odoo.log'), reach: DESK }, steps);
    expect(await exists(DESK, 'odoo-shop')).toBe(false);
  });

  it('applies an app\'s stack with Terraform through the kubeconfig Koala\'s own service account makes, then removes it the same way', async () => {
    const app = { name: 'books', namespace: 'books-1a2b3c', deploymentId: 'd1', deploymentRecordId: 'books', clusterId: KOALA.clusterId, clusterName: 'own', strategy: 'native', logFile: path.join(root, 'books.log'), reach: KOALA };
    await SyncConfigActivity({ ...app, appType: 'audiobookshelf', storage: {} }, steps);
    expect(await access.kubectl(KOALA, ['get', 'namespace', 'books-1a2b3c', '-o', 'jsonpath={.metadata.labels.app}'])).toBe('audiobookshelf');
    await DestroyAppActivity({ ...app, appType: 'audiobookshelf' }, steps);
    expect(await exists(KOALA, 'books-1a2b3c')).toBe(false);
  });

  it('stops Terraform the moment what it applies can never roll out, saying why, rather than waiting on it', async () => {
    const env = { CLUSTER_NAME: 'desk', DEPLOYMENT_ID: 'd9', DEPLOYMENT_NAME: 'stuck-9a8b7c', KUBECONFIG: await access.kubeconfigOf(DESK), STUCK_IMAGE: 'registry.invalid/koala/none:1' };
    const told: string[] = [];
    const failed = await applyWatched(steps, 'app-desk-d9', { env, logFile: path.join(root, 'stuck.log') }, { what: 'stuck', reach: DESK, namespaces: ['stuck-9a8b7c'], log: (line) => told.push(line) })
      .then(() => undefined, (err: unknown) => err);
    expect(failed, `the apply ended otherwise: ${String((failed as Error | undefined)?.message ?? failed)}`).toBeInstanceOf(CannotRollOut);
    expect((failed as CannotRollOut).why).toMatch(/pull|image/i);
    await access.kubectl(DESK, ['delete', 'namespace', 'stuck-9a8b7c', '--wait=false']);
  });

  it('applies the NVIDIA device plugin, as Koala sets up a machine without NVIDIA\'s CDI support, and fails with what to do rather than wait', async () => {
    const card = { vendor: 'nvidia' as const, model: 'NVIDIA GeForce RTX 4090', memoryMiB: 24564, resource: 'nvidia.com/gpu', count: 1, runtime: true };
    try {
      await expect(readyGpus({ access: steps.access, reach: DESK, machine: 'desk', note: () => undefined }, [card]))
        .rejects.toThrow(/the NVIDIA device plugin cannot run on desk: .*install NVIDIA's CDI support.*then set desk up again/s);
    } finally {
      await access.kubectl(DESK, ['delete', 'daemonset', 'nvidia-device-plugin-daemonset', '-n', 'kube-system', '--ignore-not-found', '--wait=false']);
    }
  });

  it('applies an app\'s stack with Terraform on another machine through the kubeconfig its workflow handed over', async () => {
    const app = { name: 'notes', namespace: 'notes-4d5e6f', deploymentId: 'd2', deploymentRecordId: 'notes', clusterId: DESK.clusterId, clusterName: 'desk', strategy: 'native', logFile: path.join(root, 'notes.log'), reach: DESK };
    await SyncConfigActivity({ ...app, appType: 'papra', storage: {} }, steps);
    expect(await exists(DESK, 'notes-4d5e6f')).toBe(true);
    await DestroyAppActivity({ ...app, appType: 'papra' }, steps);
    expect(await exists(DESK, 'notes-4d5e6f')).toBe(false);
  });
});

describe('a model downloaded on the machine that runs it', () => {
  const cache = `/var/lib/rancher/koala-test-models-${Math.random().toString(36).slice(2, 8)}`;
  let standIn: HuggingFaceStandIn;

  beforeAll(async () => { standIn = await startHuggingFaceStandIn(access, DESK, k3s.ending); });
  afterAll(async () => { await standIn?.stop(); });

  const unshown: StartupTold = { tell: async () => undefined };
  const download = (modelRepo: string, logFile?: string) => DownloadModelActivity({ clusterId: DESK.clusterId, reach: DESK, image: STAND_IN_IMAGE, modelRepo, cacheHostPath: cache, ...(logFile ? { logFile } : {}) }, { access, startups: unshown }, standIn.endpoint);

  it('fetches the model\'s files into the machine\'s cache folder, and finds them there the next time, saying so in its log', async () => {
    const log = path.join(root, 'download.log');
    expect(await download('acme/tiny', log)).toEqual({ skipped: false, modelDir: `${cache}/acme-tiny` });
    expect(await download('acme/tiny', log)).toEqual({ skipped: true, modelDir: `${cache}/acme-tiny` });
    expect(await readFile(log, 'utf8')).toMatch(/acme\/tiny is on the machine\n[\s\S]*acme\/tiny was already on the machine\n/);
  });

  it('asks again, never failing for good, when Hugging Face refused the connection', async () => {
    const refused = await DownloadModelActivity({ clusterId: DESK.clusterId, reach: DESK, image: STAND_IN_IMAGE, modelRepo: 'acme/tiny', cacheHostPath: `${cache}-refused` }, { access, startups: unshown },'http://127.0.0.1:9').then(() => undefined, (err: unknown) => err as ApplicationFailure);
    expect(refused).toBeInstanceOf(ApplicationFailure);
    expect(refused!.nonRetryable).toBe(false);
    expect(refused!.message).toMatch(/^acme\/tiny could not be downloaded from http:\/\/127\.0\.0\.1:9\/api\/models\/acme\/tiny\/revision\/main just now: it refused the connection \(ECONNREFUSED\); it is asked again$/);
  });

  it('fails with what to check: a model with no files, one Hugging Face does not have, one without config.json', async () => {
    await expect(download('acme/empty')).rejects.toThrow(/no files found for acme\/empty@main/);
    await expect(download('acme/unknown')).rejects.toThrow(/Hugging Face answered 404/);
    await expect(download('acme/noconfig')).rejects.toThrow(/config\.json is missing after downloading acme\/noconfig@main/);
  });
});
