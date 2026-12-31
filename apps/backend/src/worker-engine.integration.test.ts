import { interceptorsOf, pollersOf, REFUSING_DELETING_WORK, untilPolling, watchedRun } from '@koala/engine-core/testing/temporal';
import { afterAll, describe, expect, it } from 'vitest';
import { startCorpusStandIn } from './engine/testing/corpus-stand-in.js';
import { engineWorkerSettingsFrom, getTemporalClient, QUEUES, type DependencyStates, type EngineWorkerSettings } from './platform/index.js';
import { testAppSigningKey, testIdentityKey } from './platform/testing/keys.js';
import { workerWorld } from './platform/testing/worker-world.js';
import { MockActivityEnvironment } from '@temporalio/testing';
import { testMinioEnv } from './files/testing/real-minio.js';
import { createEngineWorker, engineWorkerSetup } from './worker-engine.js';
import type { ToolCallArgs, ToolCallOutcome } from './engine-host/temporal/contracts.js';
import { seedEngineTools } from './engine/index.js';
import { anyOf } from './platform/lib/test-matchers.js';
import { grantsActingAsOwner, grantsOver, reachingNoMachineOrModel } from './engine/testing/run-grants.js';
import { asPerson } from './platform/lib/permissions.js';
import { Readable } from 'node:stream';
import { mkdir } from 'node:fs/promises';
import { createModelService } from './models/wiring/model-wiring.js';
import { createEndpointResolver, createRunStarter, createStoredAgentRegistry, directoryFromDatabase, startStreamWorker, workflowOfRun } from './engine-host/index.js';
import { createModelNodes, hostNodesFor } from './engine-host/nodes/index.js';
import { runCancelledVia } from './engine-host/temporal/run-cancellation.js';
import { temporalWorkflowStarter } from './engine-host/temporal/workflow-starter.js';
import { conversationBound } from './engine-host/conversation-binding.js';
import { storedFilesFor } from './files/wiring/files.js';
import { ConversationTurnService } from './engine/services/ConversationTurnService.js';
import { startModelStandIn } from './models/testing/model-stand-in.js';
import { mountRouter } from './platform/routes/test-harness.js';
import { engineRouter } from './engine/routes/engine.js';
import { ApprovalService } from './engine/services/ApprovalService.js';
import axios from 'axios';
import { seedTwoProjects } from './projects/testing/project-world.js';
import type { AppToDestroy } from './activities/RemoveProjectActivities.js';

const { env, rootKey, placed, db } = await workerWorld();
const away = 'http://127.0.0.1:1';
const memoryIndex = await startCorpusStandIn();
afterAll(async () => { await memoryIndex.stop(); });

const placeFor = (role: 'root' | 'instance'): Record<string, string> => ({
  ...placed(`engine-${role}`, role),
  HEALTH_PORT: '0', TEMPORAL_ENGINE_METRICS_PORT: '0', PUBLIC_URL: away, TERRAFORM_STATE: 'local',
  ...(role === 'root'
    ? { ROOT_IDENTITY_KEY: testIdentityKey() , ROOT_APP_SIGNING_KEY: testAppSigningKey()}
    : {
      INSTANCE_ID: 'inst-1', INSTANCE_OWNER_ID: 'owner-1', ROOT_URL: away, ROOT_PUBLIC_KEYS: rootKey, INSTANCE_CLIENT_KEY: testIdentityKey(), INSTANCE_REGISTRATION_TOKEN: 'code', POD_NAME: 'luno-worker-engine-7d9f-abcde',
      GITEA_URL: away, GITEA_REACHES_KOALA_AT: away, INFISICAL_URL: away, ...testMinioEnv(),
      KOALA_REGISTRY: '127.0.0.1:1', KOALA_REGISTRY_PUSH: '127.0.0.1:1', REGISTRY_PULL_HOST: '127.0.0.1:1',
      SEARXNG_URL: away, CRAWL4AI_URL: away, CRAWL4AI_API_TOKEN: 'crawl-token', QUICKWIT_URL: memoryIndex.base, QDRANT_URL: memoryIndex.base, QDRANT_API_KEY: memoryIndex.endpoints.vectors.apiKey, TEI_URL: memoryIndex.base, CHECKS_API_URL: `${away}/api`,
    }),
});

const runningOnAnInstance = async (over: Record<string, string> = {}) => {
  const settings = engineWorkerSettingsFrom({ ...placeFor('instance'), ...over });
  const { dependencies } = await engineWorkerSetup(settings);
  const { worker, activities } = await createEngineWorker(settings, dependencies);
  return { worker, activities, dependencies, settings, ...watchedRun(worker) };
};

const streamingFor = async (settings: EngineWorkerSettings, dependencies: DependencyStates) => {
  const models = createModelService({ db, dataKey: settings.keys.data, role: settings.role, clusters: settings.clusters, endpointRules: { lab: settings.lab }, dependencies });
  const registry = createStoredAgentRegistry({ agents: directoryFromDatabase(db), procedures: { list: (ownerId?: string) => db.engine.getProcedures(ownerId) }, tools: { list: (ownerId?: string) => db.engine.getEngineTools(ownerId) }, copies: { contents: db.engine } });
  const files = storedFilesFor({ db, minio: settings.tenant.minio, temporal: getTemporalClient, engineTaskQueue: QUEUES.engine, dataDir: settings.dataDir, dependencies });
  const worker = await startStreamWorker({
    io: { to: () => ({ emit: () => true }) },
    turnLogs: db.engine,
    projects: () => db.projects.getProjects(),
    tellWhoSeesBuilds: async () => undefined,
    deletions: { store: db.projects, titles: async () => (work) => work.type },
    connection: settings,
    services: {
      registry,
      endpoints: createEndpointResolver({ models, registry }),
      streamNodes: hostNodesFor(createModelNodes({ registry, models }), ['stream']),
      runCancelled: runCancelledVia(() => getTemporalClient(), dependencies),
      storedFiles: files.activities,
    },
  });
  const temporal = await getTemporalClient();
  const runs = createRunStarter({
    ...grantsActingAsOwner(db.engine),
    machines: reachingNoMachineOrModel().machines,
    models,
    registry,
    workflows: () => temporalWorkflowStarter(temporal.workflow),
    binding: conversationBound(db),
    turns: new ConversationTurnService({ store: db.engine, log: db.engine, running: async (runId) => (await temporal.workflow.getHandle(workflowOfRun(runId)).describe()).status.name === 'RUNNING', posted: () => undefined }),
  });
  return { worker, temporal, files: files.storedFiles, fileService: files.fileService, registry, runs, ...watchedRun(worker) };
};

const chatOf = (ownerId: string, stream: Awaited<ReturnType<typeof streamingFor>>) => mountRouter({
  db,
  prefix: '/api/engine',
  user: { id: ownerId, email: `${ownerId}@example.com` },
  claims: { role: 'instance', instanceOwnerId: ownerId },
  router: (database) => engineRouter({ runs: stream.runs, conversations: () => database.engine.getConversations(), projects: () => database.projects.getProjects(), registry: stream.registry, approvals: new ApprovalService({ store: database.engine, runs: stream.runs }), attachable: (owner, fileId) => stream.fileService.attachable(owner, fileId) }),
});

const chattingOnAnInstance = async (ownerId: string) => {
  const engine = await runningOnAnInstance({ CERTIFICATES: 'internal' });
  await mkdir(engine.settings.dataDir, { recursive: true });
  const stream = await streamingFor(engine.settings, engine.dependencies);
  await seedEngineTools(db.engine);
  const chat = await chatOf(ownerId, stream);
  const stop = async () => {
    await chat.close();
    stream.worker.shutdown();
    engine.worker.shutdown();
    await Promise.all([stream.running, engine.running]);
  };
  return { stream, chat, stop };
};

describe('the engine worker, started the way its entry starts it', () => {
  it('on an instance builds its activities, polls the engine queue with them, the shared interceptors and the refusal of work being deleted, and stops when told', async () => {
    const { worker, activities, running, ended } = await runningOnAnInstance();
    const polling = { namespace: env.namespace, queue: QUEUES.engine, identity: 'luno-worker-engine-7d9f-abcde', ended };
    await untilPolling(env.client, polling);
    const registered = [...(worker.options.activities as unknown as Map<string, unknown>).keys()].sort();
    expect(registered).toEqual(Object.keys(activities).sort());
    expect(registered).toEqual(expect.arrayContaining(['EngineNodeActivity', 'EngineToolActivity', 'CheckRunScenarioActivity', 'StoredFilesCommitActivity', 'StopProjectWorkActivity', 'SweepProjectActivity']));
    expect(interceptorsOf(worker), 'the shared interceptors and the refusal of work being deleted').toEqual(REFUSING_DELETING_WORK);
    expect(worker.options.identity, 'Temporal knows the worker by its own pod').toBe('luno-worker-engine-7d9f-abcde');
    const at = '2026-11-13T10:00:00.000Z';
    await db.projects.saveTree({ id: 'tree-shop', ownerId: 'owner-1', name: 'Shop', projectIds: ['project-shop'], createdAt: at, updatedAt: at } as never);
    await db.projects.savePlanProposal({ id: 'plan-shop', ownerId: 'owner-1', conversationId: 'c1', status: 'adopting', plan: { treeId: 'tree-shop', planDoc: '', branches: [] }, createdAt: at, updatedAt: at } as never);
    const adoption = activities as unknown as { PlanAdoptProjectActivity(args: { ownerId: string; proposalId: string }): Promise<string | null> };
    expect(await new MockActivityEnvironment().run(adoption.PlanAdoptProjectActivity, { ownerId: 'owner-1', proposalId: 'plan-shop' }), 'adopting a plan into a tree works for the tree\'s project').toBe('project-shop');
    expect(await pollersOf(env.client, polling), 'the worker is up, polling as its pod').toContain('luno-worker-engine-7d9f-abcde');
    worker.shutdown();
    await running;
  });

  it('on an instance answers a person\'s tool calls with their own memory, as Mongo holds them', async () => {
    const { worker, activities, dependencies, running } = await runningOnAnInstance();
    const tools = activities as unknown as { EngineToolActivity(args: ToolCallArgs): Promise<ToolCallOutcome> };
    const grantId = (await grantsOver(db.engine).issue({ ownerId: 'owner-tools', runId: 'run-tools', principal: asPerson('owner-tools'), startedBy: 'person' })).id;
    const call = (agentSlug: string, name: string, args: Record<string, unknown>) => new MockActivityEnvironment().run(tools.EngineToolActivity, {
      ticket: { runId: `run-${name}`, depth: 0, ownerId: 'owner-tools', grantId, agentSlug, trigger: 'user' as const }, nodeId: 'tools', name, arguments: JSON.stringify(args),
    });
    await seedEngineTools(db.engine);
    const at = new Date().toISOString();
    await db.memory.saveMemory({ id: 'mem-dns', ownerId: 'owner-tools', category: 'environment_facts', scope: 'global', status: 'active', title: 'DNS lives at Cloudflare', text: 'The person manages DNS at Cloudflare.', createdAt: at, updatedAt: at });

    expect(await call('memory-keeper', 'forget_memory', { id: 'mem-dns', why: 'they moved to Porkbun' }), 'a memory is retired and taken out of the memory index').toMatchObject({ ok: true, content: 'Retired mem-dns.' });
    expect((await db.memory.getMemories('owner-tools')).find((item) => item.id === 'mem-dns')).toMatchObject({ invalidAt: anyOf(String) });
    expect(dependencies.down().map((down) => down.dependency), 'the index that answered is not shown down').not.toEqual(expect.arrayContaining(['quickwit']));

    worker.shutdown();
    await running;
  });

  it('on an instance reads a file attached in a chat with no project, kept in the chat\'s own files, and answers from it', async () => {
    const { stream, chat, stop } = await chattingOnAnInstance('owner-1');
    const conversationId = 'chat-attached';
    const at = new Date().toISOString();
    await db.engine.saveConversation({ id: conversationId, ownerId: 'owner-1', title: 'the brief', messages: [], createdAt: at, updatedAt: at });
    const brief = Buffer.from('The code word is PANGOLIN-7.\n');
    const kept = await stream.files.at('owner-1', { kind: 'conversation', id: conversationId }).upload('brief.md', Readable.from([brief]), brief.length, 'text/markdown', { replace: false });
    if (!kept.ok) throw new Error(`the attachment was not kept: ${JSON.stringify(kept)}`);
    const fileId = kept.value.id;
    const model = await startModelStandIn('', { toolFirst: { name: 'read_stored_file', arguments: { fileId } } });
    await db.models.saveModelEndpoint({ id: 'endpoint-stand-in', ownerId: 'owner-1', name: 'Stand-in', baseUrl: model.baseUrl, model: model.model, createdAt: at });

    const posted = await axios.post(chat.url('/api/engine/runs'), {
      agent: 'koala', conversationId, modelId: 'endpoint-stand-in',
      message: 'Read the file I attached and tell me the code word in it, exactly as written.',
      attachments: [{ fileId }],
    }, { validateStatus: () => true });
    expect(posted.status, JSON.stringify(posted.data)).toBe(201);
    const { runId } = posted.data as { runId: string };
    const ended = await stream.temporal.workflow.getHandle(workflowOfRun(runId)).result() as { outcome?: string; reason?: string };

    const saved = await db.engine.getConversation('owner-1', conversationId);
    const reply = saved?.messages.filter((message) => message.role === 'assistant').at(-1);
    expect(ended, 'the turn ended well').toMatchObject({ outcome: 'ok' });
    expect(saved?.messages.find((message) => message.role === 'user')?.attachments?.map((entry) => `${entry.fileId} ${entry.name}`), 'the person\'s message keeps what was attached, by its file').toEqual([`${fileId} brief.md`]);
    expect((reply?.toolCalls ?? []).map((call) => call.name), 'Koala read the file with the files tool').toContain('read_stored_file');
    expect(reply?.content, 'the reply names the file\'s code word').toContain('PANGOLIN-7');
    await model.close();
    await stop();
  });

  it('on an instance keeps a file uploaded into a project, and refuses one into a project that is being deleted, saying so', async () => {
    const { stream, stop } = await chattingOnAnInstance('owner-1');
    const at = new Date().toISOString();
    for (const id of ['open-shop', 'going-shop']) await db.projects.saveProject({ id, name: id, ownerId: 'owner-1', appType: 'gitapp', roles: [], createdAt: at });
    await db.projects.markDeleting('going-shop', { startedAt: at, requestedBy: 'owner-1', mode: 'archive' });
    const plan = Buffer.from('Open at nine.\n');
    const uploadTo = (id: string) => stream.files.at('owner-1', { kind: 'project', id }).upload('plan.md', Readable.from([plan]), plan.length, 'text/markdown', { replace: false });

    expect(await uploadTo('open-shop')).toMatchObject({ ok: true, value: { path: 'plan.md' } });
    expect((await db.projects.getProjects()).find((project) => project.id === 'open-shop'), 'the project was held open while the file was kept').toMatchObject({ lastUploadKeptAt: anyOf(String) });
    await expect(uploadTo('going-shop')).rejects.toThrow('this project is being deleted');
    expect((await db.files.storedFilesIn('owner-1', { kind: 'project', id: 'going-shop' })).map((file) => file.path)).toEqual([]);
    await stop();
  });

  it('on an instance refuses a chat message attaching a file the person does not keep, and starts no run', async () => {
    const { stream, chat, stop } = await chattingOnAnInstance('owner-1');
    const at = new Date().toISOString();
    await db.engine.saveConversation({ id: 'chat-theirs', ownerId: 'someone-else', title: 'their brief', messages: [], createdAt: at, updatedAt: at });
    await db.engine.saveConversation({ id: 'chat-mine', ownerId: 'owner-1', title: 'mine', messages: [], createdAt: at, updatedAt: at });
    const brief = Buffer.from('Not yours.\n');
    const theirs = await stream.files.at('someone-else', { kind: 'conversation', id: 'chat-theirs' }).upload('theirs.md', Readable.from([brief]), brief.length, 'text/markdown', { replace: false });
    if (!theirs.ok) throw new Error(`their file was not kept: ${JSON.stringify(theirs)}`);

    const posted = await axios.post(chat.url('/api/engine/runs'), {
      agent: 'koala', conversationId: 'chat-mine', message: 'Read this.', attachments: [{ fileId: theirs.value.id }],
    }, { validateStatus: () => true });

    expect(posted.status, 'the message is refused').toBe(400);
    expect(posted.data, 'the person is told the file is not theirs').toEqual({ error: `${theirs.value.id} is not a file you keep` });
    expect((await db.engine.getConversation('owner-1', 'chat-mine'))?.messages, 'no run started in the chat').toEqual([]);
    await stop();
  });

  it('on an instance plans a deleted project\'s app to be taken down on the machine it runs on, handing that machine over so its cluster starts', async () => {
    const { worker, activities, running } = await runningOnAnInstance();
    await seedTwoProjects(db, 'then');
    await db.infrastructure.saveCluster({ id: 'machine-studio', name: 'studio', machineId: 'studio', status: 'stopped', createdAt: 'then' } as never);
    await db.infrastructure.saveDeploymentInfo({ id: 'shop-p1-app', name: 'shop-p1', clusterId: 'machine-studio', strategy: 'native', appType: 'gitapp', deploymentId: 'shop-p1-1a2b3c', namespace: 'shop-p1-1a2b3c', ownerId: 'bo', gitappProjectId: 'p1', status: 'running' });
    const removal = activities as unknown as { RemoveProjectAppsActivity(args: { projectId: string; removalId: string }): Promise<AppToDestroy[]> };

    const planned: AppToDestroy[] = await new MockActivityEnvironment().run(removal.RemoveProjectAppsActivity, { projectId: 'p1', removalId: 'delete-project-p1' });

    expect(planned.map((app) => app.deploymentId)).toEqual(['shop-p1-app']);
    expect(planned[0]!.args).toMatchObject({ clusterId: 'machine-studio', clusterName: 'studio', deploymentId: 'shop-p1-1a2b3c', machine: { deviceId: 'studio', name: 'studio', leaving: 'shop-p1-app' } });
    worker.shutdown();
    await running;
  });

  it('is refused by its settings on root, which runs no engine worker', () => {
    expect(() => engineWorkerSettingsFrom(placeFor('root'))).toThrow(/the engine worker runs only in an instance, and ROLE is root/);
  });
});
