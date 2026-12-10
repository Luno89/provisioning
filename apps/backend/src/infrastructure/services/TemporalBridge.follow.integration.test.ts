import { join, resolve } from 'node:path';
import { Connection } from '@temporalio/client';
import { temporal } from '@temporalio/proto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { removeSteps, runSteps } from '@koala/provision';
import { memoryReporter } from '@koala/provision/testing';
import { mongoProcess, mongoProcessStep, type MongoProcess, type MongoProcessStep } from '@koala/environments/mongo';
import { testMongoPlace } from '@koala/environments/testing';
import { createDatabase } from '../../platform/lib/db-interface.js';
import { mongoTarget } from '../../platform/lib/mongo-target.js';
import { TEST_DATA_KEY } from '../../platform/lib/test-database.js';
import { DependencyStates } from '../../platform/services/DependencyStates.js';
import { encryptValue, type DeploymentMetadata, type ProjectMetadata } from '../../platform/index.js';
import { testDatabase } from '../../platform/lib/test-database.js';
import { bundled, realTemporalEnvironment } from '../../workflows/testing/temporal-test-env.js';
import { testClusterAccess } from '../testing/cluster-access.js';
import { ClusterService } from './ClusterService.js';
import { TemporalBridge } from './TemporalBridge.js';
import { resolveVllmCacheHostPath } from '../../models/index.js';
import { testDataDir } from '../../platform/testing/data-dir.js';
import { environmentForFile, testWorker } from '../../workflows/testing/test-worker.js';
import { createClient } from '@koala/engine-core/temporal';


function followedThrough(bridge: TemporalBridge): { followings: Promise<void>[]; settled: (workflowId: string) => Promise<void> } {
  const followings: Promise<void>[] = [];
  const followed = new Map<string, Promise<void>>();
  const waiting = new Map<string, () => void>();
  const follow = bridge.follow.bind(bridge);
  vi.spyOn(bridge, 'follow').mockImplementation((...args) => {
    const following = follow(...args);
    followings.push(following);
    followed.set(args[0], following);
    waiting.get(args[0])?.();
    return following;
  });
  const settled = async (workflowId: string): Promise<void> => {
    if (!followed.has(workflowId)) await new Promise<void>((done) => { waiting.set(workflowId, done); });
    await followed.get(workflowId);
  };
  return { followings, settled };
}

const file = environmentForFile(realTemporalEnvironment);

describe('following work Koala started anywhere to its end', () => {
  it('settles each app another process deploys when its workflow ends, from the record alone, and takes a workflow Temporal never had as failed', async () => {
    const db = await testDatabase();
    const namespace = file.env.namespace ?? 'default';
    const connection = await Connection.connect({ address: inject('temporalAddress') });
    const bridge = new TemporalBridge(db, testDataDir());
    bridge.client = createClient({ connection, namespace, payloads: file.env.payloads });
    const followings: Promise<void>[] = [];
    let allFollowed!: () => void;
    const threeFollowed = new Promise<void>((done) => { allFollowed = done; });
    const follow = bridge.follow.bind(bridge);
    vi.spyOn(bridge, 'follow').mockImplementation((...args) => {
      const following = follow(...args);
      followings.push(following);
      if (followings.length === 3) allFollowed();
      return following;
    });
    const taskQueue = `follow-${Math.random().toString(36).slice(2, 8)}`;
    const worker = await testWorker(file.env, { namespace, taskQueue, workflowBundle: await bundled(resolve(__dirname, '../testing/follow.fixture-workflow.ts')) });
    const app = (id: string, extra: Partial<DeploymentMetadata> = {}): DeploymentMetadata => ({ id, name: id, clusterId: 'c1', strategy: 'helm', status: 'deploying', ownerId: 'u1', temporalWorkflowId: '', ...extra });

    await worker.runUntil(async () => {
      await bridge.followWork();
      for (const [id, outcome] of [['shop', 'healthy'], ['blog', 'fails']] as const) {
        await db.infrastructure.saveDeployment(app(id, id === 'shop' ? { failure: 'an earlier attempt did not come up' } : {}));
        const workflowId = `deploy-${id}-${taskQueue}`;
        await file.env.client.workflow.start('deploys', { taskQueue, workflowId, args: [outcome] });
        await db.infrastructure.saveDeploymentInfo({ id, temporalWorkflowId: workflowId });
      }
      await db.infrastructure.saveDeployment(app('wiki', { temporalWorkflowId: `never-started-${taskQueue}` }));
      await threeFollowed;
      await Promise.all(followings);
    });
    await bridge.stop();

    const statuses = Object.fromEntries((await db.infrastructure.getDeployments()).map((dep) => [dep.id, dep.status]));
    expect(statuses).toEqual({ shop: 'running', blog: 'failed', wiki: 'failed' });
    const failures = Object.fromEntries((await db.infrastructure.getDeployments()).map((dep) => [dep.id, dep.failure]));
    expect(failures.shop).toBeUndefined();
    expect(failures.blog).toBe('the app did not come up');
    expect(failures.wiki).toMatch(/not found|no longer has|never/i);
  });
});

describe('cancelling and reading work in Temporal', () => {
  it('cancels a workflow that runs, says one that finished or never ran is not running, and reads a workflow\'s history', async () => {
    const namespace = file.env.namespace ?? 'default';
    const connection = await Connection.connect({ address: inject('temporalAddress') });
    const bridge = new TemporalBridge(await testDatabase(), testDataDir());
    bridge.client = createClient({ connection, namespace, payloads: file.env.payloads });
    const taskQueue = `cancel-${Math.random().toString(36).slice(2, 8)}`;
    const worker = await testWorker(file.env, { namespace, taskQueue, workflowBundle: await bundled(resolve(__dirname, '../testing/follow.fixture-workflow.ts')) });

    await worker.runUntil(async () => {
      const done = await file.env.client.workflow.start('deploys', { taskQueue, workflowId: `done-${taskQueue}`, args: ['healthy'] });
      await done.result();
      const waiting = await file.env.client.workflow.start('waitsToBeCancelled', { taskQueue, workflowId: `waiting-${taskQueue}` });

      expect(await bridge.cancelWorkflow(waiting.workflowId)).toBe('cancelled');
      await expect(waiting.result()).rejects.toThrow();
      expect(await bridge.cancelWorkflow(done.workflowId)).toBe('not-running');
      expect(await bridge.cancelWorkflow(`never-started-${taskQueue}`)).toBe('not-running');

      const history = await bridge.getWorkflowHistory(done.workflowId) as { type: unknown }[];
      const { EventType } = temporal.api.enums.v1;
      expect([history[0]?.type, history.at(-1)?.type]).toEqual([EventType.EVENT_TYPE_WORKFLOW_EXECUTION_STARTED, EventType.EVENT_TYPE_WORKFLOW_EXECUTION_COMPLETED]);
      expect(await bridge.getWorkflowHistory(`never-started-${taskQueue}`)).toBeNull();
      expect(await bridge.describeWorkflow(`never-started-${taskQueue}`)).toBeNull();
    });
  });
});

describe('settling the work the bridge itself starts', () => {
  it('destroys an app, resizes and syncs an app, records a build and crawls, each settled from its workflow\'s end through the record its start wrote', async () => {
    const db = await testDatabase();
    const namespace = file.env.namespace ?? 'default';
    const connection = await Connection.connect({ address: inject('temporalAddress') });
    const KEY = 'bridge-follow-key' as never;
    const bridge = new TemporalBridge(db, testDataDir(), undefined, KEY, new ClusterService(db, testClusterAccess(db, { dataKey: KEY })));
    bridge.client = createClient({ connection, namespace, payloads: file.env.payloads });
    const decided: string[] = [];
    bridge.decideRelease = async (project, since, commit) => { decided.push(`${project.id} ${since} ${commit}`); return { release: false, reason: 'nothing the app is built from changed' }; };
    const { followings, settled } = followedThrough(bridge);
    const app = (id: string, extra: Partial<DeploymentMetadata> = {}): DeploymentMetadata => ({ id, name: id, clusterId: 'c1', strategy: 'helm', status: 'running', ownerId: 'u1', temporalWorkflowId: 'done', appType: 'wordpress', deploymentId: `${id}-stack`, ...extra });

    await db.infrastructure.saveCluster({ id: 'c1', name: 'spare', provider: 'machine', machineId: 'spare', kubeconfigEnc: encryptValue('apiVersion: v1', KEY), status: 'healthy', ownerId: 'u1' });
    for (const id of ['gone', 'grown', 'synced']) await db.infrastructure.saveDeployment(app(id));
    await db.accounts.saveUser({ id: 'u1', email: 'u1@example.com', twoFactorEnabled: false, emailVerified: true, createdAt: 't', defaultModelId: 'gone' });
    await db.infrastructure.saveDeployment(app('model', { appType: 'vllm', vllmModel: 'acme/tiny', vllmGpuCount: 1, vllmCachePvc: 'shared-models' }));
    const startedSync = vi.spyOn(bridge.client.workflow, 'start');
    const project = { id: 'p1', name: 'Shop', ownerId: 'u1', giteaOwner: 'bo', giteaRepo: 'shop', autoDeployOnBuild: true, createdAt: 't' } as ProjectMetadata;
    await db.projects.saveProject(project);
    await db.infrastructure.saveDeployment(app('shop', { appType: 'gitapp', gitappProjectId: 'p1', gitappImageTag: 'reg/bo/shop:aaa' }));

    const bundle = await bundled(resolve(__dirname, '../testing/bridge.fixture-workflow.ts'));
    const workers = await Promise.all(['host-ops-queue', 'cluster-ops-queue'].map((taskQueue) => testWorker(file.env, { namespace, taskQueue, workflowBundle: bundle })));
    await workers[0]!.runUntil(workers[1]!.runUntil(async () => {
      await bridge.followWork();
      const started = [await bridge.destroyApp('gone'), await bridge.resizeDisk('grown', { data: '20Gi' }), await bridge.syncConfig('synced'), await bridge.syncConfig('model')];
      const build = await bridge.runPipeline(project, 'b'.repeat(40), 'refs/heads/main');
      expect(build).toMatchObject({ event: 'pipeline-run' });
      if (!('id' in build)) throw new Error('the build had nothing to build');
      await settled(build.id);
      for (const { id } of started) await settled(id);
      await Promise.all(followings);
    }));
    await bridge.stop();
    await connection.close();

    const deployments = new Map((await db.infrastructure.getDeployments()).map((dep) => [dep.id, dep]));
    expect(deployments.has('gone')).toBe(false);
    expect((await db.accounts.getUserById('u1'))?.defaultModelId).toBeUndefined();
    expect(deployments.get('grown')).toMatchObject({ status: 'running', storage: { data: '20Gi' } });
    expect(deployments.get('synced')).toMatchObject({ status: 'unhealthy', healthReason: 'its pod cannot pull its image' });
    const [run] = await db.releases.getPipelineRuns();
    expect(run).toMatchObject({ projectId: 'p1', status: 'succeeded', imageTag: 'reg/bo/shop:bbb', releaseSkipped: 'nothing the app is built from changed' });
    expect(decided).toEqual([`p1 aaa ${'b'.repeat(40)}`]);
    const modelSync = startedSync.mock.calls.map(([, options]) => options.args?.[0] as Record<string, unknown>).find((args) => args.name === 'model');
    expect(modelSync).toMatchObject({ appType: 'vllm', modelCacheHostPath: resolveVllmCacheHostPath('shared-models') });
    expect(String(modelSync?.modelImage)).toContain('vllm/vllm-openai');
  });

  it('destroys an app still deploying by cancelling its deploy and waiting for it to end before the removal starts', async () => {
    const db = await testDatabase();
    const namespace = file.env.namespace ?? 'default';
    const connection = await Connection.connect({ address: inject('temporalAddress') });
    const KEY = 'bridge-stop-key' as never;
    const bridge = new TemporalBridge(db, testDataDir(), undefined, KEY, new ClusterService(db, testClusterAccess(db, { dataKey: KEY })));
    bridge.client = createClient({ connection, namespace, payloads: file.env.payloads });
    const { followings, settled } = followedThrough(bridge);
    await db.infrastructure.saveCluster({ id: 'c2', name: 'desk', provider: 'machine', machineId: 'desk', kubeconfigEnc: encryptValue('apiVersion: v1', KEY), status: 'healthy', ownerId: 'u1' });
    const deployQueue = `deploying-${Math.random().toString(36).slice(2, 8)}`;
    const workers = await Promise.all([
      testWorker(file.env, { namespace, taskQueue: deployQueue, workflowBundle: await bundled(resolve(__dirname, '../testing/follow.fixture-workflow.ts')) }),
      testWorker(file.env, { namespace, taskQueue: 'cluster-ops-queue', workflowBundle: await bundled(resolve(__dirname, '../testing/bridge.fixture-workflow.ts')) }),
    ]);

    let deploy!: Awaited<ReturnType<typeof file.env.client.workflow.start>>;
    await workers[0]!.runUntil(workers[1]!.runUntil(async () => {
      deploy = await file.env.client.workflow.start('waitsToBeCancelled', { taskQueue: deployQueue, workflowId: `deploy-halfway-${deployQueue}` });
      await db.infrastructure.saveDeployment({ id: 'halfway', name: 'halfway', clusterId: 'c2', strategy: 'helm', status: 'deploying', ownerId: 'u1', temporalWorkflowId: deploy.workflowId, appType: 'wordpress', deploymentId: 'halfway-stack' });
      await bridge.followWork();
      const destroying = await bridge.destroyApp('halfway');
      await settled(destroying.id);
      await Promise.all(followings);
    }));
    await bridge.stop();
    await connection.close();

    expect((await deploy.describe()).status.name).toBe('CANCELLED');
    expect((await db.infrastructure.getDeployments()).map((dep) => dep.id)).not.toContain('halfway');
  });
});

describe('work asked for when the backend died before it started', () => {
  it('is started by the next backend under the id it was asked under, and followed to its end: a deploy, a resize, a settings change and a build', async () => {
    const db = await testDatabase();
    const namespace = file.env.namespace ?? 'default';
    const connection = await Connection.connect({ address: inject('temporalAddress') });
    const KEY = 'bridge-died-key' as never;
    const clusters = new ClusterService(db, testClusterAccess(db, { dataKey: KEY }));
    await db.infrastructure.saveCluster({ id: 'c1', name: 'spare', provider: 'machine', machineId: 'spare', kubeconfigEnc: encryptValue('apiVersion: v1', KEY), status: 'healthy', ownerId: 'u1' });
    const app = (id: string): DeploymentMetadata => ({ id, name: id, clusterId: 'c1', strategy: 'helm', status: 'running', ownerId: 'u1', temporalWorkflowId: 'done', appType: 'wordpress', deploymentId: `${id}-stack` });
    for (const id of ['grown', 'synced']) await db.infrastructure.saveDeployment(app(id));
    const project = { id: 'p1', name: 'Shop', ownerId: 'u1', giteaOwner: 'bo', giteaRepo: 'shop', createdAt: 't' } as ProjectMetadata;
    await db.projects.saveProject(project);

    const dying = new TemporalBridge(db, testDataDir(), undefined, KEY, clusters);
    dying.client = createClient({ connection, namespace, payloads: file.env.payloads });
    let reachedStart!: () => void;
    let starts = 0;
    const allAtStart = new Promise<void>((done) => { reachedStart = done; });
    vi.spyOn(dying.client.workflow, 'start').mockImplementation(() => {
      starts += 1;
      if (starts === 4) reachedStart();
      return new Promise<never>(() => undefined);
    });
    void dying.deployApp({ name: 'shop', clusterId: 'c1', appType: 'wordpress' }, 'u1');
    void dying.resizeDisk('grown', { data: '20Gi' });
    void dying.syncConfig('synced');
    void dying.runPipeline(project, 'c'.repeat(40), 'refs/heads/main');
    await allAtStart;

    const next = new TemporalBridge(db, testDataDir(), undefined, KEY, clusters);
    next.client = createClient({ connection, namespace, payloads: file.env.payloads });
    const { followings, settled } = followedThrough(next);
    const bundle = await bundled(resolve(__dirname, '../testing/bridge.fixture-workflow.ts'));
    const worker = await testWorker(file.env, { namespace, taskQueue: 'cluster-ops-queue', workflowBundle: bundle });
    await worker.runUntil(async () => {
      await next.followWork();
      await next.startAsked();
      const named = [...(await db.infrastructure.getDeployments()).map((dep) => dep.temporalWorkflowId), ...(await db.releases.getPipelineRuns()).map((run) => run.temporalWorkflowId)];
      for (const workflowId of named) if (workflowId && workflowId !== 'done') await settled(workflowId);
      await Promise.all(followings);
    });
    await next.stop();
    await connection.close();

    const deployments = new Map((await db.infrastructure.getDeployments()).map((dep) => [dep.name, dep]));
    const shop = deployments.get('shop');
    expect(shop).toMatchObject({ status: 'running', temporalWorkflowId: `app-${shop?.id}-1` });
    expect(deployments.get('grown')).toMatchObject({ status: 'running', storage: { data: '20Gi' }, temporalWorkflowId: 'app-grown-1' });
    expect(deployments.get('synced')).toMatchObject({ status: 'unhealthy', healthReason: 'its pod cannot pull its image', temporalWorkflowId: 'app-synced-1' });
    expect(await db.releases.getPipelineRuns()).toEqual([expect.objectContaining({ status: 'succeeded', imageTag: 'reg/bo/shop:bbb', temporalWorkflowId: `pipeline-run-p1-${'c'.repeat(40)}-1` })]);
  });
});

describe('following work while the database is gone', () => {
  let folder: string;
  let mongo: MongoProcess;
  let step: MongoProcessStep<object>;
  const started = (): Promise<void> => runSteps([step], {}, memoryReporter());
  const stopped = (): Promise<void> => mongo.stop({}, { line: () => undefined });

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'koala-follow-mongo-'));
    mongo = mongoProcess(await testMongoPlace(join(folder, 'mongo')));
    step = mongoProcessStep(mongo);
    await started();
  });

  afterAll(async () => {
    if (step) await removeSteps([step], {}, memoryReporter());
    if (folder) await rm(folder, { recursive: true, force: true });
  });

  it('keeps following an app whose end could not be written while Mongo was down, and writes it running once Mongo is back', async () => {
    const uri = new URL(mongo.uri());
    uri.pathname = '/follow-while-gone';
    uri.searchParams.set('heartbeatFrequencyMS', '500');
    uri.searchParams.set('serverSelectionTimeoutMS', '500');
    const db = createDatabase({ mongo: mongoTarget({ MONGO_URI: uri.toString() }), dataKey: TEST_DATA_KEY });
    const states = new DependencyStates({ process: 'backend', described: ['mongo', 'temporal'], firstMs: 200, log: () => undefined });
    db.reportReachTo(states);
    states.checkWith('mongo', () => db.ping());
    states.toldByConnection('temporal');
    await db.init();
    await states.start();
    const namespace = file.env.namespace ?? 'default';
    const connection = await Connection.connect({ address: inject('temporalAddress') });
    const bridge = new TemporalBridge(db, testDataDir(), undefined, undefined, undefined, { dependencies: states });
    bridge.client = createClient({ connection, namespace, payloads: file.env.payloads });
    const taskQueue = `gone-${Math.random().toString(36).slice(2, 8)}`;
    const worker = await testWorker(file.env, { namespace, taskQueue, workflowBundle: await bundled(resolve(__dirname, '../testing/follow.fixture-workflow.ts')) });
    let waited!: () => void;
    const waiting = new Promise<'waiting'>((heard) => { waited = () => heard('waiting'); });
    const answering = states.answering.bind(states);
    vi.spyOn(states, 'answering').mockImplementation((dependency, signal) => { if (dependency === 'mongo') waited(); return answering(dependency, signal); });

    try {
      await worker.runUntil(async () => {
        const deploy = await file.env.client.workflow.start('deploysWhenTold', { taskQueue, workflowId: `deploy-gone-${taskQueue}` });
        const record: DeploymentMetadata = { id: 'shop', name: 'shop', clusterId: 'c1', strategy: 'helm', status: 'deploying', ownerId: 'u1', temporalWorkflowId: deploy.workflowId };
        await db.infrastructure.saveDeployment(record);
        const following = bridge.follow(deploy.workflowId, 'app-deploy', 'shop', 'shop', record);

        await stopped();
        await deploy.signal('deploy');
        expect(await Promise.race([waiting, following.then(() => 'ended while Mongo was down')])).toBe('waiting');

        await started();
        await following;
      });
      expect((await db.infrastructure.getDeployments()).find((dep) => dep.id === 'shop')).toMatchObject({ status: 'running' });
    } finally {
      await bridge.stop();
      states.stop();
      await db.close();
    }
  });
});
