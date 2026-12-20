import { randomUUID } from 'node:crypto';
import { ignore } from '@koala/engine-core/failures';
import { WorkflowNotFoundError } from '@temporalio/client';
import { revokeRunSignal } from './run-revocation.js';
import type { Server as SocketServer } from 'socket.io';
import type { PersonaRecord } from '@koala/agent-engine';
import {
  type AccessRevocations, type Database, type SecretKey, servesTenants, decryptValue, type RoleConfig, startedFor, getTemporalClient,
  keepTrying, grovedTree, treeNotices, postedNotice, ownedBy,
  publicAddressProblem, principalOf, claimSettingsFrom, type ConnectionSettings, type DependencyReporter,
  isOff, type MemoryIndexReach, type Off, type StopsNaming,
} from '../../platform/index.js';
import { accountDefaultOf, type MachineService } from '../../machines/index.js';
import { PROCEDURE_CHANGE_AGENT, procedureChangeRun } from '../lib/agent-usage.js';
import {
  fingerprintOf, scenarioSubjects, BenchService, Level2Service, temporalCheckRunner, ScriptedModelService,
  bearerApi, httpCheckAccess, checksRouter, evalsLevel2Router,
} from '../../checks/index.js';
import { providerServing, type ModelService, type TreeModelsService } from '../../models/index.js';
import { restoringApp, type wireReleases } from '../../releases/index.js';
import type { RegistryHosts } from '../../instances/index.js';
import { hostedMcpUrl } from '../lib/mcp-hosted-url.js';
import { mcpReachFrom } from '../services/McpReach.js';
import {
  treeTypeChoices, treeLanguageFrom, treeExtrasFrom, dependencyNamespaceFrom, ownNamespacesFrom, TreeTypeDescriptions,
  type GiteaService, type ProjectRepoService, treeTypesRouter,
} from '../../projects/index.js';
import { type ClusterAccess, type RunningRecords, type WorkFailureService, type TemporalBridge, bindingTypesRouter, workTitle } from '../../infrastructure/index.js';
import { extensionServiceFor } from '../services/ExtensionService.js';
import { EngineToolService } from '../services/EngineToolService.js';
import { McpServerService } from '../services/McpServerService.js';
import { McpService } from '../services/McpService.js';
import { RunGrantService } from '../services/RunGrantService.js';
import type { RunTokens } from '../services/RunTokens.js';
import { revokedNotice, REVOKED_SAID } from '../lib/run-grants.js';
import type { ConversationNotice } from '../lib/conversations.js';
import { WorkspaceDependencyService } from '../services/WorkspaceDependencyService.js';
import { ConversationTurnService } from '../services/ConversationTurnService.js';
import { WorkspaceBuildService } from '../services/WorkspaceBuildService.js';
import { WorkspaceConclusionService, MemoryKeeperService, PracticeService, memoriesRouter, indexerFrom, searcherFrom, unindexerFrom, type MemoryIndexer, type MemoryIndexing, type MemorySearcher, type MemoryUnindexer } from '../../memory/index.js';
import { AgentService } from '../services/AgentService.js';
import { AgentChangeService } from '../services/AgentChangeService.js';
import { ProcedureService } from '../services/ProcedureService.js';
import { AutoModeService } from '../services/AutoModeService.js';
import { ApprovalService } from '../services/ApprovalService.js';
import { DocumentService } from '../services/DocumentService.js';
import { WorkspaceImageService } from '../services/WorkspaceImageService.js';
import type { ConversationNoticeService } from '../services/ConversationNoticeService.js';
import type { ArtifactService, FileService, StoredFilesActivities } from '../../files/index.js';
import {
  createStoredToolCatalogue, createEngineHost, storesFromDatabase, createStoredAgentRegistry, directoryFromDatabase, createEndpointResolver, createRunStarter, notifyConversationMessage, startStreamWorker, streamWorkerRun, type StreamWorkerRun,
} from '../../engine-host/index.js';
import { createModelNodes, hostNodesFor } from '../../engine-host/nodes/index.js';
import { createProcedureStore, stepNeedsReader } from '../../engine-host/registries/procedure-store.js';
import { conversationBinding } from '../../engine-host/conversation-binding.js';
import { createWorkspaceRepoResolver } from '../../engine-host/sandboxes/workspace-repos.js';
import type { KoalasCluster } from '../../engine-host/sandboxes/kube.js';
import { PRUNE_FIRST_DELAY_MS, PRUNE_INTERVAL_MS } from '../../engine-host/sandboxes/prune-images.js';
import { runCancelledVia } from '../../engine-host/temporal/run-cancellation.js';
import { BENCH_IDLE_WORKFLOW, CONVERSATION_CONCLUSION_WORKFLOW, DEFAULT_ENGINE_TASK_QUEUE, benchIdleId, conversationConclusionId, treeOfGroveRun, workflowOfRun } from '../../engine-host/temporal/contracts.js';
import { MCP_SERVER_TEMPLATES } from '../../extensions/mcp/templates.js';
import { buildWebTools, type WebToolsPlace } from './web-tools.js';
import type { DependencyWaits, Mounts } from '../../platform/index.js';
import { proceduresRouter } from '../routes/procedures.js';
import { engineRouter } from '../routes/engine.js';
import { engineToolsRouter } from '../routes/engine-tools.js';
import { agentsRouter } from '../routes/agents.js';
import { conversationsRouter } from '../routes/conversations.js';
import { documentsRouter } from '../routes/documents.js';
import { turnsRouter } from '../routes/turns.js';
import { autoModeRouter } from '../routes/auto-mode.js';
import { workspaceDependenciesRouter } from '../routes/workspace-dependencies.js';
import { mcpRouter } from '../routes/mcp.js';
import type { RequestHandler } from 'express';
import { askingPush, type PushMessage } from '../../monitoring/index.js';
import { PoisoningService } from '../services/PoisoningService.js';
import { poisoningRouter } from '../routes/poisoning.js';
import type { MachineClusterRecords } from '../../engine-host/temporal/activities.js';
import { temporalWorkflowStarter } from '../../engine-host/temporal/workflow-starter.js';
import { withWorkFor } from '@koala/engine-core/work-for';
import { namedWork, projectOfWork, type DeletionProgress } from '../../projects/index.js';
import type { AccountDeletionChange } from '../../accounts/index.js';


export interface EngineCoreDeps {
  db: Database;
  role: RoleConfig;
  temporalBridge: TemporalBridge;
  machines: Pick<MachineService, 'choiceProblem'>;
  checks: () => Pick<Level2Service, 'list'> | undefined;
  revocations?: AccessRevocations | undefined;
  runTokens: RunTokens;
  models: Pick<ModelService, 'missing' | 'route'>;
  posted: (ownerId: string, conversationId: string, projectId?: string) => void;
}

export interface EngineCore {
  extensions: ReturnType<typeof extensionServiceFor>;
  dependencyFollowers: { tools?: EngineToolService; servers?: McpServerService };
  workspaceDependencies: WorkspaceDependencyService;
  dependenciesOf: (ownerId: string) => ReturnType<WorkspaceDependencyService['catalogue']>;
  agentDirectory: ReturnType<typeof directoryFromDatabase>;
  engineRegistry: ReturnType<typeof createStoredAgentRegistry>;
  conversationTurns: ConversationTurnService;
  engineRuns: ReturnType<typeof createRunStarter>;
  workspaceBuilds: WorkspaceBuildService;
  bench: { service?: BenchService };
  agentsHolder: { service?: AgentService };
  workspaceRepos: ReturnType<typeof createWorkspaceRepoResolver>;
  workspaceConclusions: WorkspaceConclusionService;
  memoryKeeper: MemoryKeeperService;
  reportMemory: (why: string) => (report: { started: string[] }) => void;
  concluded: (ownerId: string, conversationId: string | undefined) => void;
  modelsChanged: (ownerId: string) => void;
  runningRecords: (ownerId: string) => Promise<RunningRecords>;
  runGrants: RunGrantService;
  runTokens: RunTokens;
}

const tellBench = (bench: { service?: BenchService }, ownerId: string): void => {
  void bench.service?.changed(ownerId).catch((err: unknown) => {
    console.warn(`[bench] could not hear that ${ownerId}'s agents changed, so its next idle run may not check them: ${(err as Error).message}`);
  });
};

export function engineCore(deps: EngineCoreDeps): EngineCore {
  const { db, temporalBridge } = deps;
  const engineQueue = DEFAULT_ENGINE_TASK_QUEUE;
  const extensions = extensionServiceFor(db);
  const dependencyFollowers: { tools?: EngineToolService; servers?: McpServerService } = {};
  const workspaceDependencies = new WorkspaceDependencyService({
    store: db.engine,
    tools: (ownerId) => db.engine.getEngineTools(ownerId),
    servers: (ownerId) => db.engine.getMcpServers(ownerId),
    workspaces: async (ownerId) => {
      const [published, trees] = await Promise.all([db.engine.getPublishedWorkspaces(ownerId), db.projects.getTrees()]);
      const names = new Map(trees.filter((tree) => tree.ownerId === ownerId).map((tree) => [tree.id, tree.name]));
      return published.map((workspace) => ({ ...workspace, treeName: names.get(workspace.treeId) }));
    },
    changed: async (ownerId, _name, use) => {
      if (use.tools.length) await dependencyFollowers.tools?.rebuildNeeding(ownerId, use.tools);
      const servers = await db.engine.getMcpServers(ownerId);
      for (const name of use.servers) {
        const server = servers.find((entry) => entry.name === name);
        if (server) await dependencyFollowers.servers?.recapture(ownerId, server.id);
      }
    },
  });
  const dependenciesOf = (ownerId: string) => workspaceDependencies.catalogue(ownerId);
  const bench: { service?: BenchService } = {};
  const agentsHolder: { service?: AgentService } = {};
  const agentDirectory = directoryFromDatabase(db.engine, {
    stepNeeds: stepNeedsReader({ sources: { list: (ownerId?: string) => db.engine.getProcedures(ownerId) }, published: (ownerId: string) => extensions.groups(ownerId) }),
    hidden: (ownerId: string) => extensions.hidden(ownerId),
    onChanged: (ownerId: string) => tellBench(bench, ownerId),
  });
  const engineRegistry = createStoredAgentRegistry({
    agents: agentDirectory,
    procedures: { list: (ownerId?: string) => db.engine.getProcedures(ownerId) },
    hidden: (ownerId: string) => extensions.hidden(ownerId),
    published: (ownerId: string) => extensions.groups(ownerId),
    accountDefault: async (ownerId: string) => accountDefaultOf(await db.accounts.getUserById(ownerId)),
  });
  const conversationTurns = new ConversationTurnService({
    store: db.engine,
    log: db.engine,
    posted: deps.posted,
    running: async (runId) => {
      if (!temporalBridge.isReady()) throw new Error('the backend has not connected to Temporal yet');
      try {
        return (await temporalBridge.client.workflow.getHandle(workflowOfRun(runId)).describe()).status.name === 'RUNNING';
      } catch (err) {
        if (err instanceof WorkflowNotFoundError) return false;
        throw err;
      }
    },
  });
  const runGrants = new RunGrantService({
    store: db.engine,
    tokens: deps.runTokens,
    signalRevoked: revokeRunSignal(() => {
      if (!temporalBridge.isReady()) throw new Error('Temporal is not connected');
      return temporalBridge.client.workflow;
    }),
  });
  deps.revocations?.listen((revoked) => runGrants.revokeGrantsOf(revoked));
  const engineRuns = createRunStarter({
    registry: engineRegistry,
    grants: runGrants,
    principal: async (ownerId) => principalOf((await db.accounts.getUserById(ownerId)) ?? { id: ownerId }, claimSettingsFrom(deps.role)),
    turns: conversationTurns,
    workflows: () => (temporalBridge.isReady() ? temporalWorkflowStarter(temporalBridge.client.workflow) : undefined),
    binding: conversationBinding(db),
    machines: (ownerId, choice) => deps.machines.choiceProblem(ownerId, choice),
    models: deps.models,
  });
  const workspaceBuilds = new WorkspaceBuildService({
    runs: engineRuns,
    trees: () => db.projects.getTrees(),
    hidden: (ownerId: string) => extensions.hidden(ownerId),
  });
  const workspaceRepos = createWorkspaceRepoResolver({ trees: () => db.projects.getTrees(), projects: () => db.projects.getProjects(), accountOf: async (ownerId) => (await db.projects.getGiteaAccount(ownerId))?.username });
  const projectOf = projectOfWork(db);
  const workspaceConclusions = new WorkspaceConclusionService({
    workflows: async () => (await getTemporalClient()).workflow,
    taskQueue: engineQueue,
    projectOf: (ownerId, workspace) => projectOf(ownerId, workspace.kind === 'tree' ? { treeId: workspace.id } : { conversationId: workspace.id }),
  });
  const memoryKeeper = new MemoryKeeperService({
    store: db,
    start: async (request) => { await engineRuns.start(request); },
    timer: async ({ ownerId, conversationId, signal, quietMs }) => {
      const workflows = (await getTemporalClient()).workflow;
      const where = {
        workflowId: conversationConclusionId(conversationId),
        taskQueue: engineQueue,
        args: [{ ownerId, conversationId }],
        ...startedFor(ownerId),
      };
      await withWorkFor({ project: await projectOf(ownerId, { conversationId }) }, () => (signal === 'turnEnded'
        ? workflows.signalWithStart(CONVERSATION_CONCLUSION_WORKFLOW, { ...where, signal, signalArgs: [{ quietMs: quietMs ?? 0 }] })
        : workflows.signalWithStart(CONVERSATION_CONCLUSION_WORKFLOW, { ...where, signal, signalArgs: [] })));
    },
    concludeAfterMinutes: async (ownerId, agentSlug) => (await engineRegistry.agent(ownerId, agentSlug))?.concludeAfterMinutes,
    remembersFor: async (ownerId: string) => {
      const user = await db.accounts.getUserById(ownerId);
      return Boolean(user) && !user!.space && !user!.removal;
    },
    modelMissing: (ownerId) => deps.models.missing(ownerId),
  });
  const reportMemory = (why: string) => (report: { started: string[] }) => {
    if (report.started.length > 0) console.log(`[memory] ${why}: started ${report.started.join(', ')}`);
  };
  const concluded = (ownerId: string, conversationId: string | undefined): void => {
    void memoryKeeper.settled(ownerId, conversationId).then(reportMemory('a conversation settled')).catch((err: Error) => console.warn(`[memory] ${err.message}`));
  };
  const modelsChanged = (ownerId: string): void => {
    void memoryKeeper.modelsChanged(ownerId).then(reportMemory('a model arrived')).catch((err: Error) => console.warn(`[memory] a model arrived, and what the keeper held is still held until it is resumed or the next model arrives: ${err.message}`));
    tellBench(bench, ownerId);
  };
  const runningRecords = async (ownerId: string): Promise<RunningRecords> => {
    const checks = deps.checks();
    if (!checks) throw new Error('the checks are not wired yet');
    const [trees, projects, conversations, checkRuns, releases, agents] = await Promise.all([
      db.projects.getTrees(), db.projects.getProjects(), db.engine.getConversations(), checks.list(ownerId), db.releases.getOdooReleases(ownerId), agentDirectory.agents(ownerId),
    ]);
    return {
      trees: trees.filter((entry) => entry.ownerId === ownerId),
      projects: projects.filter((entry) => entry.ownerId === ownerId),
      conversations: conversations.filter((entry) => entry.ownerId === ownerId),
      checkRuns: checkRuns.map((run) => ({ id: run.id, trigger: run.trigger as { kind?: string; agents?: string[] } | undefined, finished: run.finished, scenarios: run.scenarios })),
      releases,
      agentName: (slug) => agents.find((agent) => agent.slug === slug)?.name,
    };
  };
  return {
    extensions, dependencyFollowers, workspaceDependencies, dependenciesOf, agentDirectory, engineRegistry, conversationTurns, engineRuns, workspaceBuilds,
    bench, agentsHolder, workspaceRepos, workspaceConclusions, memoryKeeper, reportMemory, concluded, modelsChanged, runningRecords, runGrants, runTokens: deps.runTokens,
  };
}

type Releases = ReturnType<typeof wireReleases>;

export interface EngineWiringDeps {
  tenant: Mounts;
  db: Database;
  io: SocketServer;
  port: number;
  registry: RegistryHosts | { none: string };
  webTools: WebToolsPlace;
  dependencies: DependencyWaits;
  memoryIndex: MemoryIndexReach | Off;
  role: RoleConfig;
  dataKey: SecretKey;
  core: EngineCore;
  temporalBridge: TemporalBridge;
  models: ModelService;
  gitea: GiteaService;
  koalasCluster: KoalasCluster;
  access: Pick<ClusterAccess, 'reach' | 'kubectl'>;
  artifacts?: ArtifactService | undefined;
  files?: FileService | undefined;
  projectRepos: ProjectRepoService;
  customizations: Releases['customizations'];
  releaseSettings: Releases['releaseSettings'];
  treeModels: () => Pick<TreeModelsService, 'describe' | 'problem'>;
  operatorOnly: RequestHandler;
  push?: { toPerson(ownerId: string, message: PushMessage): Promise<number> } | undefined;
  mail?: { toOwner(ownerId: string, message: { subject: string; text: string }): Promise<void> } | undefined;
}

export interface EngineWiring {
  poisoning: PoisoningService;
  evalHost: ReturnType<typeof createEngineHost>;
  level2Service: Level2Service;
  procedureService: ProcedureService;
  autoModeService: AutoModeService;
  mcpCatalogue: McpServerService;
}

export async function wireEngine(deps: EngineWiringDeps): Promise<EngineWiring> {
  const keptArtifacts = deps.artifacts;
  const keptFiles = deps.files;
  const attachable = keptFiles ? { attachable: (ownerId: string, fileId: string) => keptFiles.attachable(ownerId, fileId) } : {};
  const { tenant, db, io, role, core, temporalBridge, gitea, projectRepos } = deps;
  const { extensions, dependenciesOf, agentDirectory, engineRegistry, engineRuns, workspaceBuilds, bench, agentsHolder, workspaceRepos, workspaceConclusions, conversationTurns } = core;
  const engineQueue = DEFAULT_ENGINE_TASK_QUEUE;
  const ownedTrees = async (userId: string) => ownedBy(await db.projects.getTrees(), userId);
  const ownedConversations = async (userId: string) => (await db.engine.getConversations()).filter((c) => c.ownerId === userId);

  tenant.use('/api/checks', checksRouter({ scripted: new ScriptedModelService({ store: db, dataKey: deps.dataKey }) }));

  const draftRegistry = createStoredAgentRegistry({
    agents: agentDirectory,
    procedures: { list: (ownerId?: string) => db.engine.getProcedures(ownerId) },
    tools: { list: (ownerId?: string) => db.engine.getEngineTools(ownerId) },
    hidden: (ownerId: string) => extensions.hidden(ownerId),
    published: (ownerId: string) => extensions.groups(ownerId),
  });
  const draftCatalogue = createStoredToolCatalogue({
    tools: { list: (ownerId?: string) => db.engine.getEngineTools(ownerId) },
  });

  const evalWeb = await buildWebTools(deps.webTools);
  const memoryIndex = deps.memoryIndex;
  const unindexMemories: MemoryUnindexer = isOff(memoryIndex)
    ? async () => { throw new Error(`no memory can be taken out of an index here: ${memoryIndex.off}`); }
    : unindexerFrom(memoryIndex);
  const indexMemories: MemoryIndexer = isOff(memoryIndex)
    ? async () => { throw new Error(`no memory can be indexed here: ${memoryIndex.off}`); }
    : indexerFrom(memoryIndex);
  const memoryIndexing: MemoryIndexing = { index: indexMemories, unindex: unindexMemories };
  const searchMemories: MemorySearcher = isOff(memoryIndex)
    ? async () => { throw new Error(`no memory can be searched here: ${memoryIndex.off}`); }
    : searcherFrom(memoryIndex);
  const evalHost = createEngineHost({
    runGrants: {
      check: (grantId, tool, projectId) => core.runGrants.check(grantId, tool, projectId),
      grant: (id) => core.runGrants.grant(id),
      keepHandover: (ownerId, runId, handover) => core.runGrants.keepHandover(ownerId, runId, handover),
    },
    dependencies: dependenciesOf,
    customizations: { drift: (...args) => deps.customizations.drift(...args), propose: (...args) => deps.customizations.propose(...args), exportItems: (...args) => deps.customizations.exportItems(...args) },
    treeModels: {
      describe: (ownerId, treeId) => deps.treeModels().describe(ownerId, treeId),
      problem: (ownerId, treeId, agent, modelId) => deps.treeModels().problem(ownerId, treeId, agent, modelId),
    },
    mcpHostedUrl: hostedMcpUrl({ deployments: () => db.infrastructure.getDeployments(), probeUrl: mcpReachFrom({ access: deps.access, clusterById: async (id) => (await db.infrastructure.getClusters()).find((cluster) => cluster.id === id) }).url, urlProblem: publicAddressProblem }),
    publishedWorkspaces: { get: (ownerId: string, treeId: string) => db.engine.getPublishedWorkspace(ownerId, treeId), save: (workspace) => db.engine.savePublishedWorkspace(workspace) },
    readRepoFile: async (ownerId: string, repo: string, path: string, ref: string) => (await projectRepos.readDocument(ownerId, repo, path, ref))?.content,
    writeRepoFile: (ownerId, repo, path, content, message, branch) => projectRepos.putDocument(ownerId, repo, path, content, message, branch),
    workspaceBuild: (ownerId, treeId, commit) => workspaceBuilds.start(ownerId, treeId, commit),
    treeLanguage: treeLanguageFrom(db.projects),
    treeExtras: treeExtrasFrom(db.projects, dependencyNamespaceFrom(db.infrastructure), ownNamespacesFrom(db.infrastructure)),
    ...(keptArtifacts ? { artifacts: { keep: (ownerId: string, runId: string, files: { name: string; bytes: Buffer }[]) => keptArtifacts.put(ownerId, runId, files) } } : {}),
    checks: httpCheckAccess(async (who) => bearerApi(`http://localhost:${deps.port}/api`, () => core.runTokens.bearerFor(who.grantId))),
    documents: { push: (request) => projectRepos.pushDocuments(request), pull: (request) => projectRepos.pullDocuments(request), merge: (request) => projectRepos.mergeDocuments(request), pushBranch: (request) => projectRepos.pushBranch(request), pullBranch: (request) => projectRepos.pullBranch(request), deleteBranch: (request) => projectRepos.deleteBranch(request) },
    repoFor: workspaceRepos,
    hidden: (ownerId: string) => extensions.hidden(ownerId),
    published: (ownerId: string) => extensions.groups(ownerId),
    models: deps.models,
    stores: storesFromDatabase(db, { ...memoryIndexing, search: searchMemories }),
    owners: async () => (await db.accounts.getUsers()).map((user) => user.id),
    ...(evalWeb ? { web: evalWeb } : {}),
    cluster: deps.koalasCluster,
    registry: deps.registry,
    ...(deps.webTools.dependencies ? { reportsTo: deps.webTools.dependencies } : {}),
    registryAccount: async () => ({
      owner: gitea.adminUsername,
      ...(await gitea.getAdminCredentials()),
    }),
    registryPushToken: async () => {
      const token = await gitea.createDeployToken();
      return { username: gitea.adminUsername, password: token.token, name: token.name };
    },
    revokeRegistryPushToken: (name: string) => gitea.revokeToken(name),
    registryLogin: () => gitea.registryLogin(),
    efforts: { save: (effort) => db.engine.saveRunEffort(effort) },
  });

  const practiceService = new PracticeService({ store: db.memory, indexing: memoryIndexing });
  const toolNoteService = new PracticeService({ store: db.memory, indexing: memoryIndexing, category: 'tool_note' });
  const agentChanges = new AgentChangeService({
    store: db.checks,
    savePrompt: async (ownerId, slug, prompt) => {
      const current = await engineRegistry.agent(ownerId, slug);
      if (!current || !agentsHolder.service) return { saved: false, problems: [`there is no agent called "${slug}"`] };
      const saved = await agentsHolder.service.save(ownerId, { ...current, prompt });
      return saved.saved ? { saved: true } : { saved: false, problems: saved.problems };
    },
    handOff: async (ownerId, message) => {
      const at = new Date().toISOString();
      const conversationId = randomUUID();
      await db.engine.saveConversation({ id: conversationId, ownerId, title: 'Procedure change request', messages: [], agentSlug: PROCEDURE_CHANGE_AGENT, createdAt: at, updatedAt: at });
      const started = await engineRuns.start(procedureChangeRun(ownerId, message, conversationId));
      return { conversationId, runId: started.runId };
    },
  });
  const agentFingerprints = async (ownerId: string, agents: readonly string[]): Promise<Record<string, string>> => Object.fromEntries((await Promise.all(agents.map(async (slug) => {
    const runnable = await engineRegistry.runnable(ownerId, slug).catch(ignore('an agent that cannot run has no fingerprint, and its checks fail on their own saying why'));
    return runnable ? [slug, fingerprintOf({ agent: runnable.agent, procedure: runnable.procedure })] as const : undefined;
  }))).filter((entry): entry is readonly [string, string] => entry !== undefined));

  const level2Service: Level2Service = new Level2Service({
    fingerprints: agentFingerprints,
    checks: temporalCheckRunner(() => temporalBridge.client, engineQueue),
    tools: (ownerId: string) => draftCatalogue.list(ownerId),
    agents: async (ownerId: string) => (await draftRegistry.agents(ownerId)).map((agent) => agent.slug),
    procedures: async (ownerId: string) => (await engineRegistry.procedures(ownerId)).map((procedure) => procedure.id),
    store: db.checks,
    dependencies: deps.dependencies,
    grants: core.runGrants,
    principal: async (ownerId: string) => principalOf((await db.accounts.getUserById(ownerId)) ?? { id: ownerId }, claimSettingsFrom(deps.role)),
    onFinished: async (run) => { await bench.service?.finished(run); },
  });

  bench.service = new BenchService({
    store: db,
    scenarios: async (ownerId) => (await level2Service.scenarios(ownerId)).map((scenario) => ({ id: scenario.id, agent: scenario.agent, onBench: scenario.onBench, tools: scenarioSubjects(scenario).tools })),
    fingerprints: agentFingerprints,
    practices: practiceService,
    notes: toolNoteService,
    changes: agentChanges,
    earlier: (run) => level2Service.earlier(run),
    notifyChange: (ownerId, change) => {
      io.to(`user:${ownerId}`).emit('agent-change-ready', { id: change.id, agent: change.agent, better: change.comparison?.better ?? [], worse: change.comparison?.worse ?? [] });
    },
    start: async (ownerId, plan, extra) => {
      const started = await level2Service.start({ ownerId, only: plan.scenarioIds, trigger: plan.trigger, ...extra });
      if ('unknown' in started) throw new Error(`the bench names scenarios that no longer exist: ${started.unknown.join(', ')}`);
      console.log(`[bench] ${ownerId}: started ${plan.trigger.kind} run ${started.id} (${plan.scenarioIds.length} scenarios)`);
    },
    serving: async (ownerId, model) => {
      const provider = providerServing(await deps.models.list(ownerId), model);
      return provider ? { modelId: provider.id, modelLabel: provider.name } : undefined;
    },
    modelMissing: (ownerId) => deps.models.missing(ownerId),
    benchRunning: async (ownerId) => (await level2Service.list(ownerId)).some((run) => run.state === 'running'),
    agentsRunning: async () => {
      const client = await getTemporalClient();
      for await (const _run of client.workflow.list({ query: 'WorkflowType = "AgentRunWorkflow" AND ExecutionStatus = "Running"' })) return true;
      return false;
    },
    idleTimer: async (ownerId, idleMs) => {
      await (await getTemporalClient()).workflow.signalWithStart(BENCH_IDLE_WORKFLOW, {
        workflowId: benchIdleId(ownerId),
        taskQueue: engineQueue,
        args: [{ ownerId }],
        ...startedFor(ownerId),
        signal: 'benchActivity',
        signalArgs: [{ idleMs }],
      });
    },
    notify: (ownerId, run) => {
      io.to(`user:${ownerId}`).emit('bench-regression', { runId: run.id, regressions: run.regressions ?? [], trigger: run.trigger });
    },
  });

  if (servesTenants(role)) {
    await level2Service.recover().catch((err: unknown) => {
      console.warn(`[checks] check runs left running when the backend stopped were not settled: ${(err as Error).message}`);
    });
  }

  void evalHost.workspaceImages.warm().then((images) => {
    const building = images.filter((image) => image.state === 'building');
    const failed = images.filter((image) => image.state === 'failed');
    if (building.length > 0) console.log(`[images] building ${building.length} workspace ${building.length === 1 ? 'image' : 'images'} ahead of the first run`);
    for (const image of failed) console.warn(`[images] ${image.agent}: ${image.detail ?? 'the image could not be built'}`);
  }).catch((err: Error) => console.warn(`[images] could not warm workspace images: ${err.message}`));

  const sweepImages = async (why: string): Promise<void> => {
    if (!evalHost.imagePruner) return;
    try {
      const report = await evalHost.imagePruner.prune();
      if (report.removed.length === 0 && report.failed.length === 0) return;
      console.log(`[images] ${why}: let go of ${report.removed.length}, kept ${report.kept.length}, left ${report.tooNew.length} too new`);
      for (const failure of report.failed) {
        console.warn(`[images] ${why}: could not delete ${failure.fingerprint.slice(0, 12)}: ${failure.detail}`);
      }
    } catch (err) {
      console.warn(`[images] ${why}: could not sweep the workspace images: ${(err as Error).message}`);
    }
  };
  if (servesTenants(role)) {
    setTimeout(() => { void sweepImages('after the warm'); }, PRUNE_FIRST_DELAY_MS).unref();
    setInterval(() => { void sweepImages('daily'); }, PRUNE_INTERVAL_MS).unref();
  }

  const procedureService = new ProcedureService({
    hidden: (ownerId: string) => extensions.hidden(ownerId),
    published: (ownerId: string) => extensions.groups(ownerId),
    procedures: createProcedureStore({ sources: { list: (ownerId?: string) => db.engine.getProcedures(ownerId) }, published: (ownerId: string) => extensions.groups(ownerId) }),
    sources: {
      get: (ownerId, id) => db.engine.getProcedure(ownerId, id),
      save: async (source) => {
        await db.engine.saveProcedure(source);
        if (source.ownerId) tellBench(bench, source.ownerId);
      },
      delete: (ownerId, id) => db.engine.deleteProcedure(ownerId, id),
    },
    known: async (ownerId) => ({
      tools: await (async () => {
        const hidden = await extensions.hidden(ownerId);
        return new Set((await draftCatalogue.names(ownerId)).filter((name) => !hidden.tools.has(name)));
      })(),
      agents: new Set((await engineRegistry.agents(ownerId)).map((agent) => agent.slug)),
    }),
    effort: { list: (ownerId, procedureId) => db.engine.getRunEffort(ownerId, procedureId) },
  });
  tenant.use('/api/procedures', proceduresRouter({ procedures: procedureService }));

  const autoModeService = new AutoModeService({ store: db, agentExists: async (ownerId, slug) => Boolean(await engineRegistry.agent(ownerId, slug)) });
  tenant.use('/api/engine', engineRouter({
    runs: engineRuns,
    conversations: () => db.engine.getConversations(),
    projects: () => db.projects.getProjects(),
    ...attachable,
    approvals: new ApprovalService({ store: db.engine, runs: engineRuns, autoMode: autoModeService, treeOfRun: treeOfGroveRun }),
    registry: engineRegistry,
    admin: deps.operatorOnly,
    extensions,
    images: {
      standing: (ownerId?: string) => evalHost.workspaceImages.standing(ownerId),
      prune: async () => evalHost.imagePruner?.prune(),
    },
    traces: { list: (ownerId: string, runId: string) => db.engine.getRunTraces(ownerId, runId) },
    endings: { list: (ownerId: string, runIds: readonly string[]) => core.runGrants.endings(ownerId, runIds) },
    tasks: {
      list: (ownerId: string) => db.projects.getTasks(ownerId),
      save: (task) => db.projects.saveTask(task),
    },
    ...(evalHost.acceptedNeeds ? { accepted: evalHost.acceptedNeeds } : {}),
  }));

  tenant.use('/api/engine-tools', engineToolsRouter({
    tools: core.dependencyFollowers.tools = new EngineToolService({
      catalogue: draftCatalogue,
      dependencies: dependenciesOf,
      tools: {
        list: (ownerId?: string) => db.engine.getEngineTools(ownerId),
        save: (tool) => db.engine.saveEngineTool(tool),
        remove: (ownerId, name) => db.engine.deleteEngineTool(ownerId, name),
      },
      agents: agentDirectory,
      servers: (ownerId: string) => db.engine.getMcpServers(ownerId),
      implemented: evalHost.implemented,
      images: evalHost.images,
    }),
  }));

  tenant.use('/api/agents', agentsRouter({
    agents: agentsHolder.service = new AgentService({
      agents: agentDirectory,
      records: {
        save: async (record: PersonaRecord) => {
          await db.engine.saveEnginePersona(record);
          if (record.ownerId) tellBench(bench, record.ownerId);
        },
        remove: (ownerId: string | undefined, slug: string) => db.engine.deleteEnginePersona(ownerId, slug),
      },
      tools: (ownerId: string) => draftCatalogue.list(ownerId),
      procedures: (ownerId: string) => engineRegistry.procedures(ownerId),
      published: (ownerId: string) => extensions.groups(ownerId),
      treeTypes: async (ownerId: string) => treeTypeChoices(await db.projects.getTreeTypes(ownerId), ownerId),
      servers: (ownerId: string) => db.engine.getMcpServers(ownerId),
      dependencies: dependenciesOf,
      images: evalHost.images,
    }),
  }));

  tenant.use('/api/evals/level2', evalsLevel2Router({ level2: level2Service, bench: bench.service, practices: practiceService, notes: toolNoteService, changes: agentChanges }));

  tenant.use('/api/conversations', conversationsRouter({
    db,
    workspaces: {
      conclude: (ownerId: string, conversationId: string) => workspaceConclusions.conclude(ownerId, { kind: 'conversation', id: conversationId }),
      ...(evalHost.conversationWorkspaces ? { state: (conversationId: string) => evalHost.conversationWorkspaces!.state(conversationId) } : {}),
    },
    turns: conversationTurns,
    posted: notifyConversationMessage(io),
    binding: conversationBinding(db),
    ...attachable,
    ownedConversations,
    ownedTrees,
    ownedProjects: async (userId: string) => (await db.projects.getProjects()).filter((project) => project.ownerId === userId),
  }));

  const documentService = new DocumentService({
    repoFor: workspaceRepos,
    owns: async (userId, kind, id) => (kind === 'tree'
      ? (await ownedTrees(userId)).some((tree) => tree.id === id)
      : (await ownedConversations(userId)).some((conversation) => conversation.id === id)),
    read: (userId, repo, path, ref) => projectRepos.readDocument(userId, repo, path, ref),
  });
  tenant.use('/api/documents', documentsRouter({ documents: documentService }));
  tenant.use('/api/turns', turnsRouter({ log: { read: (ownerId, turnId, after) => db.engine.getTurnLog(ownerId, turnId, after), recent: (ownerId, since, limit) => db.engine.recentTurns(ownerId, since, limit), place: (turnId) => db.engine.turnPlace(turnId) }, projects: () => db.projects.getProjects() }));
  tenant.use('/api/memories', memoriesRouter({ db, temporalBridge, indexing: memoryIndexing }));
  const poisoning = new PoisoningService({
    store: db.engine,
    memories: { list: (ownerId) => db.memory.getMemories(ownerId), save: (item) => db.memory.saveMemory(item), ...memoryIndexing },
    unseal: (sealed) => decryptValue(sealed, deps.dataKey),
    ...(deps.push ? { push: (ownerId: string, message: PushMessage) => deps.push!.toPerson(ownerId, message) } : {}),
    ...(deps.mail ? { mail: (ownerId: string, message: { subject: string; text: string }) => deps.mail!.toOwner(ownerId, message) } : {}),
  });
  tenant.use('/api/poisoning', poisoningRouter({ poisoning }));
  if (servesTenants(role)) void poisoning.follow().catch((error: Error) => console.warn(`[poisoning] could not follow what is found, so it is told when the backend next starts: ${error.message}`));

  const treeTypeDescriptions = new TreeTypeDescriptions({
    dependencies: dependenciesOf,
    releaseAgents: (ownerId) => deps.releaseSettings.agents(ownerId),
    restores: restoringApp,
    treeTypes: (ownerId) => db.projects.getTreeTypes(ownerId),
    images: (ownerId) => new WorkspaceImageService(db).list(ownerId),
    agentOf: async (ownerId, slug) => {
      const runnable = await engineRegistry.runnable(ownerId, slug);
      return runnable && { describe: runnable.agent.description, procedure: runnable.procedure };
    },
  });
  tenant.use('/api/tree-types', treeTypesRouter({
    db,
    agents: async (ownerId: string) => (await engineRegistry.agents(ownerId)).map((agent) => agent.slug),
    ownNamespaces: ownNamespacesFrom(db.infrastructure),
    describe: (ownerId, typeId) => treeTypeDescriptions.describe(ownerId, typeId),
    releaseProblem: (ownerId, how) => deps.releaseSettings.problem(ownerId, how),
  }));
  tenant.use('/api/binding-types', bindingTypesRouter({ db: db.infrastructure }));
  tenant.use('/api/auto-mode', autoModeRouter({ autoMode: autoModeService }));

  const mcpCatalogue = core.dependencyFollowers.servers = new McpServerService({
    dependencies: dependenciesOf,
    store: { list: (ownerId) => db.engine.getMcpServers(ownerId), save: (server) => db.engine.saveMcpServer(server), remove: (ownerId, id) => db.engine.deleteMcpServer(ownerId, id) },
    templates: () => MCP_SERVER_TEMPLATES,
    projects: async (ownerId) => (await db.projects.getProjects()).filter((project) => project.ownerId === ownerId),
    runs: engineRuns,
    finished: async (runId) => db.engine.findRunEffort(runId),
    deployments: () => db.infrastructure.getDeployments(),
    grants: agentDirectory,
    notes: toolNoteService,
    names: async (ownerId, deployment) => {
      const project = deployment.gitappProjectId ? (await db.projects.getProjects()).find((entry) => entry.id === deployment.gitappProjectId && entry.ownerId === ownerId) : undefined;
      const tree = project ? (await db.projects.getTrees()).find((entry) => entry.ownerId === ownerId && (entry.projectIds ?? []).includes(project.id)) : undefined;
      return { ...(tree?.name ? { treeName: tree.name } : {}), ...(project?.name ? { projectName: project.name } : {}), declared: (tree as { serviceName?: unknown } | undefined)?.serviceName as string | undefined };
    },
  });
  tenant.use('/api/workspace-dependencies', workspaceDependenciesRouter({ dependencies: core.workspaceDependencies }));
  tenant.use('/api/mcp', mcpRouter({ mcp: new McpService({ store: db.engine, catalogue: (ownerId) => db.engine.getMcpServers(ownerId) }), catalogue: mcpCatalogue }));

  return { poisoning, evalHost, level2Service, procedureService, autoModeService, mcpCatalogue };
}

export interface EngineStreamDeps {
  machineClusters?: MachineClusterRecords | undefined;
  role: RoleConfig;
  push?: { toPerson(ownerId: string, message: PushMessage): Promise<number> } | undefined;
  io: SocketServer;
  db: Database;
  connection: ConnectionSettings;
  core: EngineCore;
  models: ModelService;
  notices: Pick<ConversationNoticeService, 'post' | 'postTo'>;
  postNotice: (what: string, posting: Promise<unknown>) => void;
  workFailures: Pick<WorkFailureService, 'runEnded' | 'workflowFailed'>;
  storedFiles: StoredFilesActivities | undefined;
  dependencies: DependencyReporter;
  ownerRemovalToRoot?: { ownerRemoval(progress: DeletionProgress): Promise<{ ok: true } | { ok: false; status: number; error: string }> } | undefined;
  stopsNaming: StopsNaming;
}

export function ownerRemovalTold(deps: Pick<EngineStreamDeps, 'ownerRemovalToRoot'> & { core: Pick<EngineCore, 'runningRecords'> }): ((change: AccountDeletionChange) => Promise<void>) | undefined {
  const root = deps.ownerRemovalToRoot;
  if (!root) return undefined;
  return async ({ ownerId, progress }) => {
    const records = await deps.core.runningRecords(ownerId);
    const told = await root.ownerRemoval(namedWork(progress, (work) => workTitle(work, records)));
    if (!told.ok) throw new Error(`root would not hear how the removal of this Koala's owner stands: ${told.error}`);
  };
}

export function startEngineStream(deps: EngineStreamDeps): StreamWorkerRun {
  const { role, io, db, core } = deps;
  const { engineRegistry, memoryKeeper, bench, reportMemory } = core;
  const run = streamWorkerRun((line) => console.warn(line));
  if (!servesTenants(role)) return run;
  const { storedFiles } = deps;
  if (!storedFiles) throw new Error('the stream worker keeps the instance\'s stored files, and this backend was given none to keep');
  void keepTrying('[engine] stream worker not started yet, runs do not stream until it is', async () => {
    if (run.stopping()) return;
    const worker = await startStreamWorker({
      io,
      turnLogs: db.engine,
      deletions: {
        store: db.projects,
        titles: async (ownerId) => {
          const records = await core.runningRecords(ownerId);
          return (work) => workTitle(work, records);
        },
      },
      connection: deps.connection,
      services: {
        registry: engineRegistry,
        accountDeletionChanged: ownerRemovalTold(deps),
        endpoints: createEndpointResolver({ models: deps.models, registry: engineRegistry }),
        streamNodes: hostNodesFor(createModelNodes({ registry: engineRegistry, models: deps.models }), ['stream']),
        runCancelled: runCancelledVia(() => getTemporalClient(), deps.dependencies),
        conclude: async (event) => {
          const grown = event.kind === 'run-ended' ? grovedTree(event.runId, event.depth) : undefined;
          if (event.kind === 'run-ended' && grown) {
            deps.postNotice('a tree stopped growing', (async () => {
              const tree = (await db.projects.getTrees()).find((entry) => entry.id === grown && entry.ownerId === event.ownerId);
              if (!tree) return;
              const branchIds = new Set((await db.projects.getBranches()).filter((branch) => branch.treeId === tree.id).map((branch) => branch.id));
              const leaves = (await db.projects.getLeaves()).filter((leaf) => branchIds.has(leaf.branchId));
              const projectId = tree.projectIds?.[0];
              for (const notice of treeNotices({ id: tree.id, name: tree.name, ...(projectId ? { projectId } : {}) }, leaves, { runId: event.runId, outcome: event.outcome, ...(event.reason ? { reason: event.reason } : {}) })) {
                await deps.notices.post(event.ownerId, { treeId: tree.id, projectId }, notice);
              }
            })());
          }
          const settled = event.kind === 'run-ended'
            ? await core.runGrants.runEnded(event)
            : undefined;
          const revokedBecause = settled?.ending.ended?.how === 'revoked' ? settled.ending.ended.revokedBecause : undefined;
          if (event.kind === 'run-ended' && event.depth === 0 && revokedBecause) {
            deps.postNotice('a run ended on revocation', (async () => {
              const who = settled?.grant ? (await db.accounts.getUserById(settled.grant.personId))?.email : undefined;
              const handover = event.handover;
              const treeId = grovedTree(event.runId, event.depth);
              const projectId = settled?.grant?.scope.projectId;
              const notice: ConversationNotice = {
                key: `run-revoked:${event.runId}`,
                kind: 'run-revoked',
                text: `${revokedNotice(who, revokedBecause, handover)}${handover?.note ? `\n\n${handover.note}` : ''}`,
                line: revokedNotice(who, revokedBecause, handover),
                refs: { ...(projectId ? { projectId } : {}), ...(treeId ? { treeId } : {}), runId: event.runId },
                actions: treeId ? ['open-tree'] : [],
              };
              if (projectId || treeId) await deps.notices.post(event.ownerId, { ...(projectId ? { projectId } : {}), ...(treeId ? { treeId } : {}) }, notice);
              else if (event.conversationId) await deps.notices.postTo(event.ownerId, event.conversationId, notice);
            })());
          }
          if (event.kind === 'run-ended') {
            await deps.workFailures.runEnded({
              ...event,
              ...(revokedBecause ? { revoked: { reason: `its access was revoked: ${REVOKED_SAID[revokedBecause]}`, ...(event.handover?.note ? { handover: event.handover.note } : {}) } } : {}),
            });
          }
          reportMemory(event.kind)(await memoryKeeper.handle(event));
          await bench.service?.activity(event);
        },
        workflowFailed: async (report) => { await deps.workFailures.workflowFailed(report); },
        benchIdle: async (ownerId) => (bench.service ? bench.service.idle(ownerId) : 'nothing'),
        post: async (ownerId, posted) => {
          const notice = postedNotice(posted);
          if (notice) await deps.notices.post(ownerId, { treeId: notice.refs.treeId, projectId: notice.refs.projectId }, notice);
        },
        asking: async (ownerId, tool) => { await deps.push?.toPerson(ownerId, askingPush(tool)); },
        ...(deps.machineClusters ? { machineClusters: deps.machineClusters } : {}),
        storedFiles,
      },
    });
    run.started(worker);
    if (!run.stopping()) console.log('[engine] stream worker polling engine-stream-queue');
  }, (message) => console.warn(message), (reason) => deps.stopsNaming('Starting the stream worker', reason));
  return run;
}
