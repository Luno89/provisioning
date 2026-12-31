import { generateKeyPairSync } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse, interceptHttp } from '@koala/engine-core/testing/http';
import type { ProjectMetadata, PipelineRunMetadata } from './platform/index.js';
import { DependencyStates, engineWorkerSettingsFrom } from './platform/index.js';
import { clusterAccessFrom, getHfModelSize } from './infrastructure/index.js';
import { dependencyStatesFor } from './platform/wiring/dependencies.js';
import { memoryDatabase } from './platform/testing/memory-database.js';
import { testDataDir } from './platform/testing/data-dir.js';
import { testIdentityKey, testKeyEnv, testKeys } from './platform/testing/keys.js';
import { buildActivities, deployBuiltImage, engineWorkerSetup } from './worker-engine.js';
import { seedTwoProjects } from './projects/testing/project-world.js';
import { MockActivityEnvironment } from '@temporalio/testing';
import type { AppToDestroy } from './activities/RemoveProjectActivities.js';
import type { RecordTracesArgs, ToolCallArgs, ToolCallOutcome } from './engine-host/temporal/contracts.js';
import { seedEngineTools } from './engine/index.js';
import { grantsOver } from './engine/testing/run-grants.js';
import { asPerson } from './platform/lib/permissions.js';

vi.mock('./platform/index.js', async (actual) => ({
  ...(await actual<typeof import('./platform/index.js')>()),
  getTemporalClient: async () => ({ workflow: {} }),
}));

const away = 'http://127.0.0.1:1';
const rootKey = Buffer.from(String(generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }))).toString('base64');

const onAnInstance = () => engineWorkerSettingsFrom({
  NODE_ENV: 'development', ...testKeyEnv('engine-unit'), ROLE: 'instance', MONGO_URI: 'mongodb://127.0.0.1:1/koala',
  TEMPORAL_CONNECTION_ADDRESS: '127.0.0.1:1', TEMPORAL_NAMESPACE: 'default', TEMPORAL_TLS_CA: `${testDataDir()}/no-ca.pem`, DATA_DIR: testDataDir(),
  HEALTH_PORT: '0', TEMPORAL_ENGINE_METRICS_PORT: '0', PUBLIC_URL: away, TERRAFORM_STATE: 'local',
  INSTANCE_ID: 'inst-1', INSTANCE_OWNER_ID: 'owner-1', INSTANCE_MACHINE_ID: 'machine-desk', ROOT_URL: away, ROOT_PUBLIC_KEYS: rootKey, INSTANCE_CLIENT_KEY: testIdentityKey(), INSTANCE_REGISTRATION_TOKEN: 'code', POD_NAME: 'luno-worker-engine-7d9f-abcde',
  GITEA_URL: away, GITEA_REACHES_KOALA_AT: away, INFISICAL_URL: away, MINIO_ENDPOINT: '127.0.0.1:1', MINIO_ROOT_USER: 'koala', MINIO_ROOT_PASSWORD: 'not-a-secret', MINIO_BUCKET: 'koala',
  KOALA_REGISTRY: '127.0.0.1:1', KOALA_REGISTRY_PUSH: '127.0.0.1:1', REGISTRY_PULL_HOST: '127.0.0.1:1',
  SEARXNG_URL: away, CRAWL4AI_URL: away, CRAWL4AI_API_TOKEN: 'crawl-token', QUICKWIT_URL: away, QDRANT_URL: away, QDRANT_API_KEY: 'vectors', TEI_URL: away, CHECKS_API_URL: `${away}/api`,
});

const made: DependencyStates[] = [];
const network = interceptHttp();
afterEach(() => { for (const states of made.splice(0)) states.stop(); });

describe('setting the engine worker up', () => {
  it('checks its own cluster among what it depends on, and refuses to go on without Temporal\'s certificate authority', async () => {
    const settings = onAnInstance();
    const states = new DependencyStates({ process: settings.koalaProcess, described: ['cluster'] });
    made.push(states);
    await expect(engineWorkerSetup(settings, async () => states)).rejects.toThrow(`Temporal's certificate authority is not at ${settings.temporal.caPath}`);
    await states.start();
    expect(states.stateOf('cluster')).toMatchObject({ state: 'down' });
  });

  it('gives every dependency it is described as using a check, Hugging Face among them, and reports Hugging Face reach to those states', async () => {
    network.use(
      http.get('https://huggingface.co/api/models', () => HttpResponse.json([])),
      http.get('https://huggingface.co/api/models/org/model/tree/main', () => new HttpResponse(null, { status: 503 })),
      http.all('http://127.0.0.1:1/*', () => HttpResponse.error()),
    );
    const settings = onAnInstance();
    const states = dependencyStatesFor(settings);
    made.push(states);
    for (const fromWatch of ['mongo', 'temporal', 'collector'] as const) states.checkWith(fromWatch, async () => undefined);
    await expect(engineWorkerSetup(settings, async () => states)).rejects.toThrow(`Temporal's certificate authority is not at ${settings.temporal.caPath}`);
    await states.start();
    expect(states.stateOf('huggingface')).toEqual({ state: 'answering' });
    await expect(getHfModelSize('org/model', 'main')).rejects.toMatchObject({ status: 503, dependency: 'huggingface' });
    expect(states.stateOf('huggingface')).toMatchObject({ state: 'down' });
  });

  it('watches its dependencies knowing Koala\'s own cluster as the one it runs on', async () => {
    const settings = onAnInstance();
    const states = new DependencyStates({ process: settings.koalaProcess, described: ['cluster'] });
    made.push(states);
    let koalasCluster: (() => string) | undefined;
    await expect(engineWorkerSetup(settings, async (_settings, _telemetry, reaching) => { koalasCluster = reaching.koalasCluster; return states; })).rejects.toThrow(`Temporal's certificate authority is not at ${settings.temporal.caPath}`);
    expect(koalasCluster?.()).toBe(clusterAccessFrom(settings.clusters, { role: settings.role.role }).own().clusterId);
  });
});

describe('building the engine worker\'s activities', () => {
  it('refuses when the worker has no pod of its own, since every Gitea token it makes carries the pod that made it', async () => {
    const settings = { ...onAnInstance(), pod: { off: 'this worker runs as a process' } };
    const states = dependencyStatesFor(settings);
    made.push(states);
    await expect(buildActivities(settings, states, memoryDatabase())).rejects.toThrow('the engine worker makes Gitea tokens, which carry the pod that made them: this worker runs as a process');
  });
});

describe('what a run did, as the engine worker keeps it', () => {
  const trace = (sequence: number, node: string): RecordTracesArgs['traces'][number] => ({ sequence, step: sequence, node, origin: node, kind: 'call-model', role: 'step', cleanup: false, startedAt: 1, durationMs: 5, inputs: {} });

  it('keeps every step against its run, with exactly which contents of its procedure, agent and copy it ran, for its owner alone', async () => {
    const settings = onAnInstance();
    const states = dependencyStatesFor(settings);
    made.push(states);
    const db = memoryDatabase();
    const ranIt = { ownerId: 'owner-1', runId: 'run-1', agentSlug: 'koala', procedureId: 'interactive-chat', procedureVersion: '2', procedureContentName: 'a'.repeat(64), agentContentName: 'b'.repeat(64), copyContentName: 'c'.repeat(64) };
    const activities = await buildActivities(settings, states, db) as unknown as { EngineRecordTracesActivity(args: RecordTracesArgs): Promise<void> };
    await new MockActivityEnvironment().run(activities.EngineRecordTracesActivity, { ...ranIt, traces: [trace(0, 'ask'), trace(1, 'answer')] });

    expect(await db.engine.getRunTraces('owner-1', 'run-1')).toMatchObject([{ ...ranIt, node: 'ask' }, { ...ranIt, node: 'answer' }]);
    expect(await db.engine.getRunTraces('someone', 'run-1')).toEqual([]);
  });

  it('marks a turn that read what is live as told from builds, and no other turn', async () => {
    const settings = onAnInstance();
    const states = dependencyStatesFor(settings);
    made.push(states);
    const db = memoryDatabase();
    await seedEngineTools(db.engine);
    const activities = await buildActivities(settings, states, db) as unknown as { EngineToolActivity(args: ToolCallArgs): Promise<ToolCallOutcome> };
    const calls = async (runId: string, name: string) => {
      const grantId = (await grantsOver(db.engine).issue({ ownerId: 'owner-1', runId, principal: asPerson('owner-1'), startedBy: 'person' })).id;
      await new MockActivityEnvironment().run(activities.EngineToolActivity, { ticket: { runId, depth: 0, ownerId: 'owner-1', grantId, agentSlug: 'koala', trigger: 'user' as const }, nodeId: 'tools', name, arguments: '{}' });
      return db.engine.turnAboutBuilds(runId);
    };
    expect(await calls('turn-live', 'app_drift')).toBe(true);
    expect(await calls('turn-tasks', 'list_tasks')).toBe(false);
  });
});

describe('a tree\'s run that never started, as the engine worker ends it', () => {
  it('leaves the run nothing it may do, and every other run its own', async () => {
    const settings = onAnInstance();
    const states = dependencyStatesFor(settings);
    made.push(states);
    const db = memoryDatabase();
    const grants = grantsOver(db.engine);
    const never = await grants.issue({ ownerId: 'owner-1', runId: 'grove-run-t1~a', principal: asPerson('owner-1'), startedBy: 'person' });
    const other = await grants.issue({ ownerId: 'owner-1', runId: 'grove-run-t2~a', principal: asPerson('owner-1'), startedBy: 'person' });

    const activities = await buildActivities(settings, states, db) as unknown as { GroveRunNeverStartedActivity(args: { runId: string }): Promise<void> };
    await new MockActivityEnvironment().run(activities.GroveRunNeverStartedActivity, { runId: 'grove-run-t1~a' });

    const now = grantsOver(db.engine);
    expect(await now.check(never.id, 'read_file', undefined)).toEqual({ problem: 'This run has ended, so it may not use read_file.' });
    expect(await now.check(other.id, 'read_file', undefined)).toEqual({ principal: asPerson('owner-1') });
  });
});

describe('taking a deleted project\'s apps down, as the engine worker plans it', () => {
  it('hands over the machine each app runs on, so the destroy starts that machine\'s cluster', async () => {
    const settings = onAnInstance();
    const states = dependencyStatesFor(settings);
    made.push(states);
    const db = memoryDatabase();
    await seedTwoProjects(db, 'then');
    await db.infrastructure.saveCluster({ id: 'machine-studio', name: 'studio', machineId: 'studio', status: 'stopped', createdAt: 'then' } as never);
    await db.infrastructure.saveDeploymentInfo({ id: 'shop-p1-app', name: 'shop-p1', clusterId: 'machine-studio', strategy: 'native', appType: 'gitapp', deploymentId: 'shop-p1-1a2b3c', namespace: 'shop-p1-1a2b3c', ownerId: 'bo', gitappProjectId: 'p1', status: 'running' });

    const activities = await buildActivities(settings, states, db) as unknown as { RemoveProjectAppsActivity(args: { projectId: string; removalId: string }): Promise<AppToDestroy[]> };
    const planned: AppToDestroy[] = await new MockActivityEnvironment().run(activities.RemoveProjectAppsActivity, { projectId: 'p1', removalId: 'delete-project-p1' });

    expect(planned.map((app) => app.deploymentId)).toEqual(['shop-p1-app']);
    expect(planned[0]!.args).toMatchObject({ clusterId: 'machine-studio', machine: { deviceId: 'studio', name: 'studio', leaving: 'shop-p1-app' } });
  });

  it('plans a model server deployment through planAppDeploy and refuses when the target cluster has no GPUs', async () => {
    const settings = onAnInstance();
    const states = dependencyStatesFor(settings);
    made.push(states);
    const db = memoryDatabase();
    await seedEngineTools(db.engine);
    await db.infrastructure.saveAppSpec({ id: 'vllm', builtIn: true, label: 'vLLM', uiDefaults: { strategies: ['native'] } } as never);
    await db.infrastructure.saveCluster({ id: 'machine-studio', name: 'studio', ownerId: 'owner-1', machineId: 'studio', status: 'healthy', createdAt: 'then' } as never);
    const grantId = (await grantsOver(db.engine).issue({ ownerId: 'owner-1', runId: 'run-plan', principal: asPerson('owner-1'), startedBy: 'person' })).id;

    const activities = await buildActivities(settings, states, db) as unknown as { EngineToolActivity(args: ToolCallArgs): Promise<ToolCallOutcome> };
    const outcome = await new MockActivityEnvironment().run(activities.EngineToolActivity, {
      ticket: { runId: 'run-plan', depth: 0, ownerId: 'owner-1', grantId, agentSlug: 'koala', trigger: 'user' as const },
      nodeId: 'tools',
      name: 'propose_deploy_app',
      arguments: JSON.stringify({ appType: 'vllm', name: 'my-llm', cluster: 'studio', model: 'Qwen/Qwen3-8B', gpuCount: 1 }),
    }) as ToolCallOutcome;

    expect(outcome.ok).toBe(false);
    expect(outcome.content).toMatch(/GPU/i);
  });

  it('still resolves a built-in service binding and proposes the dependency card when reading custom binding types fails', async () => {
    const settings = onAnInstance();
    const states = dependencyStatesFor(settings);
    made.push(states);
    const db = memoryDatabase();
    await seedEngineTools(db.engine);
    await db.projects.saveProject({ id: 'p1', name: 'notes', ownerId: 'owner-1', appType: 'gitapp', createdAt: 'then' } as ProjectMetadata);
    vi.spyOn(db.infrastructure, 'getBindingTypes').mockRejectedValue(new Error('binding store unavailable'));
    const grantId = (await grantsOver(db.engine).issue({ ownerId: 'owner-1', runId: 'run-bind', principal: asPerson('owner-1'), startedBy: 'person' })).id;

    const activities = await buildActivities(settings, states, db) as unknown as { EngineToolActivity(args: ToolCallArgs): Promise<ToolCallOutcome> };
    const outcome = await new MockActivityEnvironment().run(activities.EngineToolActivity, {
      ticket: { runId: 'run-bind', depth: 0, ownerId: 'owner-1', grantId, agentSlug: 'koala', trigger: 'user' as const },
      nodeId: 'tools',
      name: 'propose_project_dependency',
      arguments: JSON.stringify({ projectId: 'p1', service: 'koala-store', as: 'files' }),
    }) as ToolCallOutcome;

    expect(outcome.ok).toBe(true);
    expect(outcome.content).toContain('let notes use koala-store');
    expect(await db.engine.getActionProposals('owner-1')).toEqual([expect.objectContaining({
      kind: 'add_project_dependency',
      params: { projectId: 'p1', service: 'koala-store', as: 'files' },
      status: 'proposed',
    })]);
  });

  it('refuses list_checks with why when the engine worker runs as root and holds no run tokens', async () => {
    const settings = { ...onAnInstance(), role: { role: 'root' as const } };
    const states = dependencyStatesFor(settings);
    made.push(states);
    const db = memoryDatabase();
    await seedEngineTools(db.engine);
    const grantId = (await grantsOver(db.engine).issue({ ownerId: 'owner-1', runId: 'run-checks', principal: asPerson('owner-1'), startedBy: 'person' })).id;

    const activities = await buildActivities(settings, states, db) as unknown as { EngineToolActivity(args: ToolCallArgs): Promise<ToolCallOutcome> };
    const outcome = await new MockActivityEnvironment().run(activities.EngineToolActivity, {
      ticket: { runId: 'run-checks', depth: 0, ownerId: 'owner-1', grantId, agentSlug: 'check-writer', trigger: 'user' as const },
      nodeId: 'tools',
      name: 'list_checks',
      arguments: JSON.stringify({}),
    }) as ToolCallOutcome;

    expect(outcome.ok).toBe(false);
    expect(outcome.content).toContain('root runs no runs of a person, so it holds no run tokens');
  });
});

describe('deploying a release\'s built image, as the engine worker does', () => {
  const project = { id: 'proj-1', name: 'notes', ownerId: 'u1', appType: 'gitapp', targetClusterId: 'machine-desk', createdAt: 'then' } as ProjectMetadata;
  const run = { id: 'run-1', projectId: 'proj-1', commitSha: 'abc', ref: 'main', attempt: 1, status: 'succeeded', logFile: '/logs/run-1.log', startedAt: 'then', imageTag: 'registry.local/notes:abc' } as PipelineRunMetadata;

  const world = async (start: () => Promise<unknown> = async () => ({})) => {
    const db = memoryDatabase();
    await db.projects.saveProject(project);
    await db.releases.savePipelineRun(run);
    const started: Array<{ workflowId: string; args: unknown[] }> = [];
    const handedOver: string[] = [];
    const deploy = deployBuiltImage({
      db,
      client: async () => ({ workflow: { start: vi.fn(async (_workflow: unknown, options: { workflowId: string; args: unknown[] }) => { await start(); started.push(options); }) } }) as never,
      clusterById: async (id) => (id === 'machine-desk' ? { id, name: 'desk', status: 'healthy', machineId: 'desk', createdAt: 'then' } as never : undefined),
      handOver: async (id) => { handedOver.push(id); return { clusterId: id, machine: { deviceId: 'desk' } } as never; },
      logDir: testDataDir(),
      masterKey: testKeys('image-deploy').data,
      toolCalling: { decide: async () => ({}) } as never,
    });
    return { db, deploy, started, handedOver };
  };

  it('refuses, naming what is gone, when the project or its build no longer exists', async () => {
    const { deploy, started } = await world();
    await expect(deploy('proj-gone', 'run-1')).rejects.toThrow('the project proj-gone is gone');
    await expect(deploy('proj-1', 'run-gone')).rejects.toThrow('the build run-gone is gone');
    expect(started).toEqual([]);
  });

  it('starts the build\'s image on the project\'s cluster, handing that cluster over, and marks the build promoted to that deployment', async () => {
    const { db, deploy, started, handedOver } = await world();
    const { workflowId } = await deploy('proj-1', 'run-1');
    expect(handedOver).toEqual(['machine-desk']);
    expect(started.map((one) => one.workflowId)).toEqual([workflowId]);
    expect(started[0]!.args[0]).toMatchObject({ clusterId: 'machine-desk', machine: { deviceId: 'desk' } });
    const [deployment] = await db.infrastructure.getDeployments();
    expect(deployment).toMatchObject({ name: 'notes', ownerId: 'u1', gitappProjectId: 'proj-1', webRepo: 'registry.local/notes', webTag: 'abc', temporalWorkflowId: workflowId });
    expect((await db.releases.getPipelineRuns()).find((one) => one.id === 'run-1')?.deploymentId).toBe(deployment!.id);
  });

  it('answers with Temporal\'s state when Temporal cannot take the start yet, rather than saying it deployed', async () => {
    const { deploy } = await world(async () => { throw Object.assign(new Error('connect ECONNREFUSED 10.43.0.9:7233'), { code: 'ECONNREFUSED' }); });
    await expect(deploy('proj-1', 'run-1')).rejects.toMatchObject({ status: 503, dependency: 'temporal' });
  });
});
