import { bindChatWithItsFiles } from '../../files/index.js';
import type { Server as SocketServer } from 'socket.io';
import { type Database, type SecretKey, secretNotice, getTemporalClient, servesTenants, type RoleConfig } from '../../platform/index.js';
import type { ProjectReach } from '../lib/project-reach.js';
import { usersPrivateOnceGiteaIsUp } from '../services/gitea-start.js';
import { groveAgentOf, resolveTreeType, renderStarterFiles, versionVars } from '../lib/tree-types.js';
import { PROJECT_REMOVAL_PROGRESS_QUERY, type ProjectRemovalStep } from '../lib/project-removal.js';
import { ProjectRepoService } from '../services/ProjectRepoService.js';
import { ProjectChannelService } from '../services/ProjectChannelService.js';
import { ItemChatService } from '../services/ItemChatService.js';
import { ConversationNoticeService, type DocumentService, type RunCopies, type WorkspaceBuildService, type extensionServiceFor } from '../../engine/index.js';
import { projectSecretsFor } from '../services/ProjectSecretsService.js';
import { TreeHomeService } from '../services/TreeHomeService.js';
import { ProjectRemovalService, temporalPurges, type RestoredNeeds } from '../services/ProjectRemovalService.js';
import type { DependencyRefusals, ProjectDeletionMode } from '../../platform/index.js';
import { temporalRemovalWorkflows } from '../../accounts/index.js';
import { TreeModelsService, treeAgentsFrom, type ModelService } from '../../models/index.js';
import { GroveRunService } from '../services/GroveRunService.js';
import { GroveDeletionService } from '../services/GroveDeletionService.js';
import { GroveOrderService } from '../services/GroveOrderService.js';
import { TreeWorkspaceService } from '../services/TreeWorkspaceService.js';
import { PlanService } from '../services/PlanService.js';
import { koalasClusterFor, webhookUrlAt } from '../lib/project-shipping.js';
import type { GiteaService } from '../services/GiteaService.js';
import type { InfisicalService, InfrastructureService, ClusterService, AppService, TemporalBridge, Here, WhenPieceUp } from '../../infrastructure/index.js';
import { OwnersMachines } from '../../machines/index.js';
import type { WorkspaceConclusionService } from '../../memory/index.js';
import { previewPush, type PushMessage } from '../../monitoring/index.js';
import type { createEngineHost, createRunStarter, createStoredAgentRegistry } from '../../engine-host/index.js';
import { createGroveLauncher } from '../../engine-host/grove-launcher.js';
import { runAskingVia } from '../../engine-host/temporal/run-cancellation.js';
import { DEFAULT_ENGINE_TASK_QUEUE } from '../../engine-host/temporal/contracts.js';
import { notifyConversationNotice, notifyGroveChanged } from '../../engine-host/temporal/stream-worker.js';
import { treeWorkspaceRunId, type createWorkspaceRepoResolver } from '../../engine-host/sandboxes/workspace-repos.js';
import { BUILD_WORKSPACE } from '../../extensions/workspace/procedures.js';
import { platformGroups } from '../../extensions/installed.js';
import { projectsRouter } from '../routes/projects.js';
import { projectRoomsRouter } from '../routes/project-rooms.js';
import { itemChatsRouter } from '../routes/item-chats.js';
import { treesRouter } from '../routes/trees.js';
import { askedWorkRouter } from '../routes/asked-work.js';
import { AskedWorkService } from '../services/AskedWorkService.js';
import { plansRouter } from '../routes/plans.js';
import { branchesRouter } from '../routes/branches.js';
import { leavesRouter } from '../routes/leaves.js';
import { projectPeopleRouter, type HeldOnProject } from '../routes/people.js';
import { koalaPeopleRouter } from '../routes/koala-people.js';
import { designsRouter } from '../routes/designs.js';
import { designBookFor, type DesignFiles } from '../services/DesignBook.js';
import { DesignService } from '../services/DesignService.js';
import { boardRouter } from '../routes/board.js';
import { GroveItemService } from '../services/GroveItemService.js';
import { storyReadsRouter } from '../routes/story-reads.js';
import { StoryReads } from '../services/StoryReads.js';
import { talkRouter } from '../routes/talk.js';
import { projectTalkRouter } from '../routes/project-talk.js';
import { TalkService } from '../services/TalkService.js';
import type { ProjectPresence } from '../services/ProjectPresence.js';
import { ProjectPeopleAtRoot } from '../services/ProjectPeopleAtRoot.js';
import type { Mounts } from '../../platform/index.js';

const PUSHED_NOTICES: readonly string[] = ['preview-ready'];

export interface ProjectsCoreDeps {
  db: Database;
  push?: { toPerson(ownerId: string, message: PushMessage): Promise<number> } | undefined;
  io: SocketServer;
  here: Here;
  dataKey: SecretKey;
  gitea: GiteaService;
  webhooksTo: string | undefined;
  infisical: InfisicalService;
  podName: string | undefined;
  refusals: DependencyRefusals;
}

export interface ProjectsCore {
  projectRepoService: ProjectRepoService;
  channels: ProjectChannelService;
  itemChats: ItemChatService;
  notices: ConversationNoticeService;
  postNotice: (what: string, posting: Promise<unknown>) => void;
  projectSecrets: ReturnType<typeof projectSecretsFor>;
  treeHome: TreeHomeService;
  restoredNeeds: RestoredNeeds;
}

const webhooksAt = (backend: string | undefined): ((projectId: string) => Promise<string>) | undefined =>
  backend === undefined ? undefined : async (projectId) => webhookUrlAt(backend, projectId);

export function projectsCore(deps: ProjectsCoreDeps): ProjectsCore {
  const { db, io, gitea } = deps;
  const projectRepoService = new ProjectRepoService(db, gitea, deps.dataKey, webhooksAt(deps.webhooksTo), { defaultCluster: koalasClusterFor(deps.here), process: deps.podName, refusals: deps.refusals });
  const channels = new ProjectChannelService({
    conversation: (ownerId, id) => db.engine.getConversation(ownerId, id),
    save: (conversation) => db.engine.saveConversation(conversation),
    bind: bindChatWithItsFiles(db),
    trees: () => db.projects.getTrees(),
    saveProjectInfo: (project) => db.projects.saveProjectInfo(project),
  });
  const itemChats = new ItemChatService({
    leaves: () => db.projects.getLeaves(),
    branches: () => db.projects.getBranches(),
    trees: () => db.projects.getTrees(),
    conversation: (ownerId, id) => db.engine.getConversation(ownerId, id),
    save: (conversation) => db.engine.saveConversation(conversation),
  });
  const notices = new ConversationNoticeService({
    conversations: () => db.engine.getConversations(),
    append: (ownerId, conversationId, message) => db.engine.appendNotice(ownerId, conversationId, message),
    told: notifyConversationNotice(io),
    channelOf: async (ownerId, projectId) => {
      const project = (await db.projects.getProjects()).find((entry) => entry.id === projectId && entry.ownerId === ownerId);
      return project ? (await channels.ensure(project))?.id : undefined;
    },
    itemChatOf: async (ownerId, item) => (await itemChats.ensure(ownerId, item))?.id,
    pushed: async (ownerId, notice) => {
      if (deps.push && PUSHED_NOTICES.includes(notice.kind)) await deps.push.toPerson(ownerId, previewPush(notice.text));
    },
  });
  const postNotice = (what: string, posting: Promise<unknown>) => { posting.catch((err: Error) => console.warn(`[notices] ${what}: ${err.message}`)); };
  const projectSecrets = projectSecretsFor({
    db: db.projects,
    backend: deps.infisical,
    readToken: async (ownerId) => (await projectRepoService.mintReadToken(ownerId)).token,
    asked: (request) => { if (request.projectId) postNotice('a secret was asked for', notices.post(request.ownerId, { projectId: request.projectId, treeId: request.treeId }, secretNotice({ ...request, projectId: request.projectId }))); },
  });
  const treeHome = new TreeHomeService({
    treeTypes: (ownerId) => db.projects.getTreeTypes(ownerId),
    projects: () => db.projects.getProjects(),
    createProject: (ownerId, project) => projectRepoService.createProject(ownerId, project),
    registerProject: (ownerId, name, id) => projectRepoService.register(ownerId, name, { id }),
    starter: async (type, tree) => renderStarterFiles(type.files, { projectName: tree.name, registryHost: await gitea.getRegistryHost(), ...versionVars(type, tree) }),
    saveTree: (tree) => db.projects.saveTree(tree),
    secrets: projectSecrets,
    channel: (project) => channels.ensure(project),
    saveNeeds: (project, needs) => db.projects.saveProjectInfo({ id: project.id, needs }),
  });
  const restoredNeeds: RestoredNeeds = {
    webhook: (projectId) => projectRepoService.rehook(projectId),
    secrets: async (projectId) => { await deps.infisical.workspaceIdFor(projectId); },
  };
  return { projectRepoService, channels, itemChats, notices, postNotice, projectSecrets, treeHome, restoredNeeds };
}

type EngineHost = Awaited<ReturnType<typeof createEngineHost>>;

export interface ProjectsWiringDeps {
  tenant: Mounts;
  db: Database;
  io: SocketServer;
  role: RoleConfig;
  dataKey: SecretKey;
  core: ProjectsCore;
  gitea: GiteaService;
  refusals: DependencyRefusals;
  setUp: WhenPieceUp;
  infra: InfrastructureService;
  clusters: ClusterService;
  apps: AppService;
  temporalBridge: TemporalBridge;
  models: ModelService;
  registry: ReturnType<typeof createStoredAgentRegistry>;
  runs: ReturnType<typeof createRunStarter>;
  extensions: ReturnType<typeof extensionServiceFor>;
  evalHost: Pick<EngineHost, 'checkNeeds' | 'treeWorkspaceFiles' | 'treeWorkspaces'>;
  workspaceBuilds: Pick<WorkspaceBuildService, 'start'>;
  workspaceConclusions: Pick<WorkspaceConclusionService, 'conclude'>;
  workspaceRepos: ReturnType<typeof createWorkspaceRepoResolver>;
  concluded: (ownerId: string, conversationId: string | undefined) => void;
  projectReach: ProjectReach;
  rootToken: (() => Promise<string>) | undefined;
  held: HeldOnProject | undefined;
  presence: ProjectPresence;
  designFiles: DesignFiles;
  documents: Pick<DocumentService, 'read'>;
  runCopies: Pick<RunCopies, 'procedureOfRun'>;
}

export interface ProjectsWiring {
  treeModels: TreeModelsService;
  groveRuns: GroveRunService;
  groveDeletion: GroveDeletionService;
  groveOrder: GroveOrderService;
  planService: PlanService;
  talk: TalkService;
  designs: DesignService;
}

export function wireProjects(deps: ProjectsWiringDeps): ProjectsWiring {
  const { tenant, db, io, core, gitea, temporalBridge, evalHost } = deps;
  const { projectRepoService, channels, itemChats, treeHome } = core;
  const engineQueue = DEFAULT_ENGINE_TASK_QUEUE;

  if (servesTenants(deps.role)) {
    usersPrivateOnceGiteaIsUp(gitea, deps.refusals, deps.setUp);
  }

  const projectRemoval = new ProjectRemovalService({
    store: db,
    workflows: temporalRemovalWorkflows<{ projectId: string; mode: ProjectDeletionMode }, ProjectRemovalStep>(() => temporalBridge.client, engineQueue, PROJECT_REMOVAL_PROGRESS_QUERY),
    purges: temporalPurges(async () => temporalBridge.client, engineQueue),
    needs: core.restoredNeeds,
  });
  tenant.use('/api/projects', projectsRouter({
    db, projectRepoService, temporalBridge, projectReach: deps.projectReach,
    giteaService: gitea, clusterService: deps.clusters, removal: projectRemoval, channels,
    changed: notifyGroveChanged(io),
  }));
  const { instance } = deps.role;
  const peopleAtRoot = instance && deps.rootToken ? new ProjectPeopleAtRoot({ rootUrl: instance.rootUrl, instanceId: instance.id, token: deps.rootToken }) : undefined;
  tenant.use('/api/projects', projectPeopleRouter({ db, people: peopleAtRoot, held: deps.held, presence: deps.presence }));
  tenant.use('/api/koala-people', koalaPeopleRouter({ db, people: peopleAtRoot }));
  tenant.use('/api/items', itemChatsRouter({ items: itemChats, db: db.projects }));
  tenant.use('/api/projects', projectRoomsRouter({ channels, db, projectReach: deps.projectReach }));
  const talk = new TalkService({ db });
  tenant.use('/api/talk', talkRouter({ talk }));
  tenant.use('/api/projects', projectTalkRouter({ talk, projectReach: deps.projectReach }));
  const designs = new DesignService({ db, book: designBookFor(db, deps.designFiles), notices: core.notices, changed: notifyGroveChanged(io) });
  tenant.use('/api/projects', designsRouter({ designs, projectReach: deps.projectReach }));

  const treeModels = new TreeModelsService({ store: db.projects, models: deps.models, agentOf: treeAgentsFrom(deps.registry), machineProblems: new OwnersMachines(db.machines).problems, groups: platformGroups });
  const groveRuns = new GroveRunService({
    store: db,
    asking: runAskingVia(() => getTemporalClient()),
    ...(evalHost.checkNeeds ? { checkNeeds: evalHost.checkNeeds } : {}),
    launcher: createGroveLauncher({
      hidden: (ownerId: string) => deps.extensions.hidden(ownerId),
      runs: deps.runs,
      client: () => (temporalBridge.isReady() ? temporalBridge.client.workflow : undefined),
      agentFor: async (ownerId: string, treeId: string) => {
        const tree = (await db.projects.getTrees()).find((entry) => entry.id === treeId && entry.ownerId === ownerId);
        return groveAgentOf(await resolveTreeType(db.projects, ownerId, tree?.type));
      },
      leafRun: async (leafId: string) => (await db.projects.getLeaves()).find((leaf) => leaf.id === leafId)?.runId,
      modelFor: (ownerId, treeId, agentSlug) => treeModels.modelFor(ownerId, treeId, agentSlug),
      projectOf: async (ownerId: string, treeId: string) => (await db.projects.getTrees()).find((entry) => entry.id === treeId && entry.ownerId === ownerId)?.projectIds?.[0],
    }),
  });
  const treeConclusions = { release: (treeId: string, ownerId: string) => deps.workspaceConclusions.conclude(ownerId, { kind: 'tree', id: treeId }) };
  const groveDeletion = new GroveDeletionService({
    store: db,
    workflows: { stop: (workflowId) => temporalBridge.cancelIfRunning(workflowId) },
    workspaces: treeConclusions,
  });
  const groveOrder = new GroveOrderService({ store: db.projects });
  const treeWorkspace = evalHost.treeWorkspaceFiles ? new TreeWorkspaceService({
    trees: () => db.projects.getTrees(),
    files: evalHost.treeWorkspaceFiles.files,
    compose: evalHost.treeWorkspaceFiles.compose,
    published: (ownerId, treeId) => db.engine.getPublishedWorkspace(ownerId, treeId),
    builds: (ownerId) => db.engine.getRunEffort(ownerId, BUILD_WORKSPACE.id),
    startBuild: (ownerId, treeId, commit) => deps.workspaceBuilds.start(ownerId, treeId, commit),
  }) : undefined;
  tenant.use('/api/trees', treesRouter({
    db,
    ...(treeWorkspace ? { workspaceFile: treeWorkspace } : {}),
    order: groveOrder,
    home: treeHome,
    workspaces: { state: (treeId) => evalHost.treeWorkspaces.state(treeId), ...treeConclusions },
    runs: groveRuns,
    models: treeModels,
    changed: notifyGroveChanged(io),
    deletion: groveDeletion,
    landings: {
      pullRequests: async (ownerId, treeId) => {
        const repo = await deps.workspaceRepos(treeWorkspaceRunId(treeId));
        const account = await db.projects.getGiteaAccount(ownerId);
        if (!repo || !account) return [];
        return (await gitea.findRepo(account.username, repo.repo)) ? gitea.pullRequests(account.username, repo.repo) : [];
      },
    },
  }));
  const planService = new PlanService({
    store: db.projects,
    adopter: temporalBridge,
    onSettled: deps.concluded,
    stories: async (ownerId) => (await db.projects.getLeaves()).filter((leaf) => leaf.ownerId === ownerId).map((leaf) => ({ id: leaf.id, title: leaf.title, status: leaf.status })),
  });
  const askedWork = new AskedWorkService({
    store: db.projects,
    plans: planService,
    agentRuns: async (ownerId, agent) => (await deps.registry.runnable(ownerId, agent)) !== undefined,
  });
  tenant.use('/api/trees', askedWorkRouter({ asked: askedWork, changed: notifyGroveChanged(io) }));
  tenant.use('/api/plans', plansRouter({ plans: planService, grove: db.projects }));
  tenant.use('/api/branches', branchesRouter({ db: db.projects, deletion: groveDeletion, order: groveOrder, changed: notifyGroveChanged(io) }));
  tenant.use('/api/leaves', leavesRouter({ db: db.projects, runs: groveRuns, deletion: groveDeletion }));
  tenant.use('/api', boardRouter({ db: db.projects, items: new GroveItemService({ store: db.projects }), projectReach: deps.projectReach, changed: notifyGroveChanged(io) }));
  const storyReads = new StoryReads({
    procedureOfRun: (ownerId, runId) => deps.runCopies.procedureOfRun(ownerId, runId),
    vocabulary: async (ownerId) => (await deps.extensions.list(ownerId)).map((state) => state.extension),
    endings: (ownerId, runIds) => db.engine.getRunEndings(ownerId, runIds),
    documents: deps.documents,
    treeTypes: (ownerId) => db.projects.getTreeTypes(ownerId),
    registry: deps.registry,
  });
  tenant.use('/api', storyReadsRouter({ db: db.projects, reads: storyReads, aboutBuilds: (turnId) => db.engine.turnAboutBuilds(turnId) }));
  return { treeModels, groveRuns, groveDeletion, groveOrder, planService, talk, designs };
}
