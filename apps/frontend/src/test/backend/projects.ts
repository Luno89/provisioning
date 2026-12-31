import { afterAll } from 'vitest'
import type { Client, WorkflowHandle } from '@temporalio/client'
import { projectPeopleRouter } from '../../../../backend/src/projects/routes/people'
import { koalaPeopleRouter } from '../../../../backend/src/projects/routes/koala-people'
import { BOOKS, rootServingPeople, type RootServingPeople } from '../../../../backend/src/projects/testing/root-people'
import { heldOnProject } from '../../../../backend/src/projects/testing/held-on-project'
import { defaultPayloadConverter, WorkflowNotFoundError, type SearchAttributePair } from '@temporalio/common'
import { OWNER_ATTRIBUTE, ownedQuery, ownerIn } from '../../../../backend/src/platform/lib/workflow-owner'
import type { ProjectMetadata } from '../../../../backend/src/platform/lib/types'
import { projectReachIn, type ProjectReach } from '../../../../backend/src/projects/lib/project-reach'
import { startBackend, type Backend, type Site } from './site'
import { COLLABORATOR_ROLE } from '../../../../backend/src/platform/lib/permissions'
import { DATA_KEY, machinesOf, type Machines } from './machines'
import { outsideThisTier } from './outside'
import { projectsRouter } from '../../../../backend/src/projects/routes/projects'
import { TalkService } from '../../../../backend/src/projects/services/TalkService'
import { DesignService } from '../../../../backend/src/projects/services/DesignService'
import { designBookFor, type DesignBook } from '../../../../backend/src/projects/services/DesignBook'
import { designsRouter } from '../../../../backend/src/projects/routes/designs'
import { storedFilesTwin } from '../../../../backend/src/files/testing/stored-files-twin'
import { ConversationNoticeService } from '../../../../backend/src/engine/services/ConversationNoticeService'
import type { DocumentService } from '../../../../backend/src/engine/services/DocumentService'
import { storyReadsRouter } from '../../../../backend/src/projects/routes/story-reads'
import { StoryReads } from '../../../../backend/src/projects/services/StoryReads'
import { talkRouter } from '../../../../backend/src/projects/routes/talk'
import { projectTalkRouter } from '../../../../backend/src/projects/routes/project-talk'
import { notifyConversationMessage, notifyConversationNotice, notifyGroveChanged, notifyRoomRead } from '../../../../backend/src/engine-host/temporal/stream-worker'
import { projectRoomsRouter } from '../../../../backend/src/projects/routes/project-rooms'
import { itemChatsRouter } from '../../../../backend/src/projects/routes/item-chats'
import { treesRouter } from '../../../../backend/src/projects/routes/trees'
import { askedWorkRouter } from '../../../../backend/src/projects/routes/asked-work'
import { AskedWorkService } from '../../../../backend/src/projects/services/AskedWorkService'
import { plansRouter } from '../../../../backend/src/projects/routes/plans'
import { branchesRouter } from '../../../../backend/src/projects/routes/branches'
import { boardRouter } from '../../../../backend/src/projects/routes/board'
import { GroveItemService } from '../../../../backend/src/projects/services/GroveItemService'
import { leavesRouter } from '../../../../backend/src/projects/routes/leaves'
import { treeTypesRouter } from '../../../../backend/src/projects/routes/tree-types'
import { secretRequestsRouter } from '../../../../backend/src/projects/routes/secret-requests'
import { ProjectChannelService } from '../../../../backend/src/projects/services/ProjectChannelService'
import { ItemChatService } from '../../../../backend/src/projects/services/ItemChatService'
import { ProjectRemovalService, temporalPurges, type RestoredNeeds } from '../../../../backend/src/projects/services/ProjectRemovalService'
import { GroveRunService } from '../../../../backend/src/projects/services/GroveRunService'
import { GroveDeletionService } from '../../../../backend/src/projects/services/GroveDeletionService'
import { GroveOrderService } from '../../../../backend/src/projects/services/GroveOrderService'
import { TreeHomeService } from '../../../../backend/src/projects/services/TreeHomeService'
import { PlanService } from '../../../../backend/src/projects/services/PlanService'
import { SecretRequestService } from '../../../../backend/src/projects/services/SecretRequestService'
import { ownNamespacesFrom } from '../../../../backend/src/projects/lib/tree-types'
import { groveAgentOf, resolveTreeType } from '../../../../backend/src/projects/lib/tree-types'
import { PROJECT_REMOVAL_PROGRESS_QUERY, type ProjectRemovalStep } from '../../../../backend/src/projects/lib/project-removal'
import { temporalRemovalWorkflows } from '../../../../backend/src/accounts/services/AccountRemovalService'
import { TreeModelsService, treeAgentsFrom } from '../../../../backend/src/models/services/TreeModelsService'
import { ModelService } from '../../../../backend/src/models/services/ModelService'
import { conversationsRouter, type ConversationsRouterDeps } from '../../../../backend/src/engine/routes/conversations'
import { ConversationTurnService } from '../../../../backend/src/engine/services/ConversationTurnService'
import { extensionServiceFor } from '../../../../backend/src/engine/services/ExtensionService'
import { createRunStarter, type WorkflowStarter } from '../../../../backend/src/engine-host/registries/run-starter'
import { createStoredAgentRegistry } from '../../../../backend/src/engine-host/registries/registry'
import { directoryFromDatabase } from '../../../../backend/src/engine-host/registries/agent-directory'
import { conversationBinding, conversationBound } from '../../../../backend/src/engine-host/conversation-binding'
import { createGroveLauncher } from '../../../../backend/src/engine-host/grove-launcher'
import { accountDefaultOf } from '../../../../backend/src/machines/lib/machine-runs'
import { OwnersMachines } from '../../../../backend/src/machines/services/OwnersMachines'
import { TemporalBridge } from '../../../../backend/src/infrastructure/services/TemporalBridge'
import { ClusterService } from '../../../../backend/src/infrastructure/services/ClusterService'
import type { AppService } from '../../../../backend/src/infrastructure/services/AppService'
import type { GiteaService } from '../../../../backend/src/projects/services/GiteaService'
import { ProjectRepoService } from '../../../../backend/src/projects/services/ProjectRepoService'
import { platformGroups } from '../../../../backend/src/extensions/installed'
import { treeTypeOfProject } from '../../../../backend/src/projects/lib/tree-types'
import { ODOO_TREE_TYPE } from '../../../../backend/src/projects/lib/tree-type-seeds'
import { releaseHowOf } from '../../../../backend/src/releases/lib/release-run'
import { CHART_FILE } from '../../../../backend/src/releases/lib/odoo-release'
import { latestBuildOf, projectMajor } from '../../../../backend/src/releases/lib/client-import'
import { OdooReleaseService } from '../../../../backend/src/releases/services/OdooReleaseService'
import { ReleaseSettings } from '../../../../backend/src/releases/services/ReleaseSettings'
import { ProjectAppService } from '../../../../backend/src/releases/services/ProjectAppService'
import { CustomizationsService } from '../../../../backend/src/releases/services/CustomizationsService'
import { ClientImportService } from '../../../../backend/src/releases/services/ClientImportService'
import { releaseSettingsRouter } from '../../../../backend/src/releases/routes/release-settings'
import { projectAppRouter } from '../../../../backend/src/releases/routes/project-app'
import { customizationsRouter } from '../../../../backend/src/releases/routes/customizations'
import { clientImportRouter } from '../../../../backend/src/releases/routes/client-import'
import { releasesRouter } from '../../../../backend/src/releases/routes/releases'
import { engineReleaseRuns } from '../../../../backend/src/engine-host/release-runs'
import { ODOO_RELEASE_ADAPTER } from '../../../../backend/src/extensions/odoo/release-adapter'
import type { SlotCluster } from '../../../../backend/src/extensions/releases/slot-cluster'
import { testClusterAccess } from '../../../../backend/src/infrastructure/testing/cluster-access'
import { releaseDecider } from '../../../../backend/src/releases/services/release-decider'
import { changesIn } from '../../../../backend/src/releases/services/repo-changes'
import { testDataDir } from '../../../../backend/src/platform/testing/data-dir'
import { copiesIn, runsActingAsTheirOwner } from '../../../../backend/src/engine/testing/run-grants'
import { DependencyStates } from '../../../../backend/src/platform/services/DependencyStates'

export interface PaperWorkflow {
  workflowType: string
  workflowId: string
  owner: string | undefined
  args: unknown[]
  memo: Record<string, unknown>
  status: 'RUNNING' | 'CANCELLED' | 'COMPLETED'
  signals: { name: string; args: unknown[] }[]
}

const PAPER_STARTED = new Date('2026-11-06T00:00:00Z')
const LISTED = new RegExp(`^${OWNER_ATTRIBUTE.name} = "([^"]*)"( AND ExecutionStatus = "Running")?$`)

const listedOn = (workflows: Map<string, PaperWorkflow>, query: string | undefined) => {
  const asked = LISTED.exec(query ?? '')
  if (!asked) throw new Error(`the paper Temporal lists one owner's workflows, running or all, as ${ownedQuery('<owner>')} with AND ExecutionStatus = "Running" or without; it was asked ${JSON.stringify(query)}`)
  const [, owner, runningOnly] = asked
  return [...workflows.values()].filter((found) => found.owner === owner && (!runningOnly || found.status === 'RUNNING'))
}

export interface PaperTemporal {
  client: Client
  starter: WorkflowStarter
  workflows: Map<string, PaperWorkflow>
  complete: (workflowId: string, result: unknown) => void
}

export function temporalOnPaper(): PaperTemporal {
  const workflows = new Map<string, PaperWorkflow>()
  const ends = new Map<string, (err: Error) => void>()
  const completions = new Map<string, (result: unknown) => void>()
  const results = new Map<string, Promise<unknown>>()
  const begin = (workflowType: string, workflowId: string, owner: string | undefined, args: unknown[], memo: Record<string, unknown>) => {
    workflows.set(workflowId, { workflowType, workflowId, owner, args, memo, status: 'RUNNING', signals: [] })
    results.set(workflowId, new Promise<unknown>((resolve, reject) => { ends.set(workflowId, reject); completions.set(workflowId, resolve) }))
  }
  const missing = (workflowId: string) => new WorkflowNotFoundError(`workflow ${workflowId} not found`, workflowId, undefined)
  const known = (workflowId: string): PaperWorkflow => {
    const found = workflows.get(workflowId)
    if (!found) throw missing(workflowId)
    return found
  }
  const handle = (workflowId: string) => ({
    workflowId,
    describe: async () => {
      const found = known(workflowId)
      return { workflowId, status: { name: found.status }, startTime: PAPER_STARTED, memo: found.memo }
    },
    signal: async (name: string, ...args: unknown[]) => { known(workflowId).signals.push({ name, args }) },
    query: async () => [],
    cancel: async () => {
      const found = known(workflowId)
      found.status = 'CANCELLED'
      const failed = new Error('cancelled')
      failed.name = 'WorkflowFailedError'
      ends.get(workflowId)?.(failed)
    },
    terminate: async () => undefined,
    result: () => results.get(workflowId) ?? Promise.reject(missing(workflowId)),
  }) as unknown as WorkflowHandle
  const workflow = {
    start: async (type: string | ((...args: never[]) => unknown), options: { workflowId: string; args?: unknown[]; memo?: Record<string, unknown>; typedSearchAttributes?: SearchAttributePair[] }) => {
      begin(typeof type === 'string' ? type : type.name, options.workflowId, ownerIn(options.typedSearchAttributes), options.args ?? [], options.memo ?? {})
      return handle(options.workflowId)
    },
    getHandle: (workflowId: string) => handle(workflowId),
    list: (options?: { query?: string }) => {
      const found = listedOn(workflows, options?.query)
      return (async function* listed() {
        for (const each of found) yield { workflowId: each.workflowId, type: each.workflowType, status: { name: each.status }, startTime: PAPER_STARTED, memo: each.memo }
      })()
    },
    withAbortSignal: <R>(signal: AbortSignal, fn: () => Promise<R>): Promise<R> => new Promise<R>((resolve, reject) => {
      if (signal.aborted) { reject(signal.reason); return }
      signal.addEventListener('abort', () => { reject(signal.reason) }, { once: true })
      fn().then(resolve, reject)
    }),
  }
  const starter: WorkflowStarter = {
    start: async (workflowType, options) => {
      begin(workflowType, options.workflowId, options.owner, options.args, options.memo)
      return { workflowId: options.workflowId }
    },
    signal: async (workflowId, name, payload) => { known(workflowId).signals.push({ name, args: payload === undefined ? [] : [payload] }) },
  }
  const complete = (workflowId: string, result: unknown): void => {
    known(workflowId).status = 'COMPLETED'
    completions.get(workflowId)?.(result)
  }
  const history = {
    getWorkflowExecutionHistory: async ({ execution }: { execution?: { workflowId?: string | null } | null }) => {
      const found = workflows.get(execution?.workflowId ?? '')
      if (!found) throw Object.assign(new Error('5 NOT_FOUND: no such workflow'), { code: 5, details: 'no such workflow', metadata: {} })
      return { history: { events: [{ workflowExecutionStartedEventAttributes: { input: { payloads: found.args.map((arg) => defaultPayloadConverter.toPayload(arg)) } } }] } }
    },
  }
  return {
    client: outsideThisTier<Client>('Temporal', {
      workflow: outsideThisTier<Client['workflow']>('Temporal workflow', workflow as unknown as Partial<Client['workflow']>),
      workflowService: history as unknown as Client['workflowService'],
      options: { namespace: 'paper', loadedDataConverter: { payloadConverter: defaultPayloadConverter, payloadCodecs: [] } } as unknown as Client['options'],
    }),
    starter, workflows, complete,
  }
}

export interface ProjectsSide {
  machines: Machines
  temporal: PaperTemporal
  bridge: TemporalBridge
  clusters: ClusterService
  runs: ReturnType<typeof createRunStarter>
  registry: ReturnType<typeof createStoredAgentRegistry>
  agents: ReturnType<typeof directoryFromDatabase>
  channels: ProjectChannelService
  projectReach: ProjectReach
  root: RootServingPeople
  models: ModelService
  groveRuns: GroveRunService
  designBook: DesignBook
}

export interface OwnersPeople {
  backend: Backend
  side: ProjectsSide
  ownersProject(name: string): Promise<string>
}

export async function ownersPeople(options: Parameters<typeof startBackend>[1] = {}): Promise<OwnersPeople> {
  let side: ProjectsSide | undefined
  const backend = await startBackend(async (site) => { side = await projectsOf(site) }, options)
  const owner = await backend.signIn()
  await side!.root.ownerIs(owner)
  const ownersProject = async (name: string): Promise<string> => {
    const id = `p-${name.toLowerCase()}`
    await backend.db.projects.saveProject({ id, name, ownerId: owner.id, roles: [COLLABORATOR_ROLE], createdAt: new Date().toISOString() } as ProjectMetadata)
    return id
  }
  return { backend, side: side!, ownersProject }
}

export async function projectsOf(site: Site, given: { attachable?: ConversationsRouterDeps['attachable'] } = {}): Promise<ProjectsSide> {
  const { api, db } = site
  const machines = await machinesOf(site)
  const temporal = temporalOnPaper()
  const clusters = new ClusterService(db, testClusterAccess(db, { dataKey: DATA_KEY }))
  const bridge = new TemporalBridge(db, testDataDir(), undefined, DATA_KEY, clusters, { connect: async () => temporal.client })
  await bridge.start()
  const gitea = outsideThisTier<GiteaService>('Gitea')
  const extensions = extensionServiceFor(db)
  const agents = directoryFromDatabase(db, { hidden: (ownerId) => extensions.hidden(ownerId) })
  const registry = createStoredAgentRegistry({
    agents,
    procedures: { list: (ownerId) => db.engine.getProcedures(ownerId) },
    hidden: (ownerId) => extensions.hidden(ownerId),
    published: (ownerId) => extensions.groups(ownerId),
    accountDefault: async (ownerId) => accountDefaultOf(await db.accounts.getUserById(ownerId)),
  })
  const turns = new ConversationTurnService({ store: db.engine, log: db.engine, running: async () => true, posted: notifyConversationMessage(site.io) })
  const copies = copiesIn(db.engine)
  const runs = createRunStarter({
    ...runsActingAsTheirOwner(),
    copies,
    registry,
    turns,
    workflows: () => temporal.starter,
    binding: conversationBound(db),
    machines: (ownerId, choice) => machines.machines.choiceProblem(ownerId, choice),
  })
  const projectReach = projectReachIn(db.projects)
  const channels = new ProjectChannelService({
    conversation: (ownerId, id) => db.engine.getConversation(ownerId, id),
    save: (conversation) => db.engine.saveConversation(conversation),
    bind: (ownerId, conversationId, binding) => db.engine.bindConversation(ownerId, conversationId, binding),
    trees: () => db.projects.getTrees(),
    saveProjectInfo: (project) => db.projects.saveProjectInfo(project),
  })
  const itemChats = new ItemChatService({
    leaves: () => db.projects.getLeaves(),
    branches: () => db.projects.getBranches(),
    trees: () => db.projects.getTrees(),
    conversation: (ownerId, id) => db.engine.getConversation(ownerId, id),
    save: (conversation) => db.engine.saveConversation(conversation),
  })
  const treeHome = new TreeHomeService({
    treeTypes: (ownerId) => db.projects.getTreeTypes(ownerId),
    projects: () => db.projects.getProjects(),
    createProject: () => { throw new Error('a tree that produces a service gets its project through Gitea, which the integration tier never reaches') },
    registerProject: (ownerId, name, id) => new ProjectRepoService(db, gitea, outsideThisTier<object>('the key that seals secrets') as never, undefined, { refusals: outsideThisTier('the dependency refusals') }).register(ownerId, name, { id }),
    starter: async () => [],
    saveTree: (tree) => db.projects.saveTree(tree),
    secrets: { ensure: () => { throw new Error('a tree type\'s secrets go into Infisical, which the integration tier never reaches') } },
    channel: (project) => channels.ensure(project),
    saveNeeds: (project, needs) => db.projects.saveProjectInfo({ id: project.id, needs }),
  })
  const removal = new ProjectRemovalService({
    store: db,
    workflows: temporalRemovalWorkflows<{ projectId: string; mode: 'archive' | 'permanent' }, ProjectRemovalStep>(() => temporal.client, 'engine-ops-queue', PROJECT_REMOVAL_PROGRESS_QUERY),
    purges: temporalPurges(async () => temporal.client, 'engine-ops-queue'),
    needs: outsideThisTier<RestoredNeeds>('Gitea and Infisical'),
  })
  const projectRepos = outsideThisTier<ProjectRepoService>('Gitea')
  api.use('/projects', projectsRouter({ db, projectRepoService: projectRepos, temporalBridge: bridge, projectReach, giteaService: gitea, clusterService: clusters, removal, channels, changed: notifyGroveChanged(site.io) }))
  api.use('/items', itemChatsRouter({ items: itemChats, db: db.projects }))
  const root = await rootServingPeople(undefined, [BOOKS])
  afterAll(() => root.close())
  api.use('/projects', projectPeopleRouter({ db, people: root.koala(), held: heldOnProject().held, presence: site.presence }))
  api.use('/koala-people', koalaPeopleRouter({ db, people: root.koala() }))
  api.use('/projects', projectRoomsRouter({ channels, db, projectReach }))
  const talk = new TalkService({ db })
  api.use('/talk', talkRouter({ talk }))
  api.use('/projects', projectTalkRouter({ talk, projectReach }))
  const designBook = designBookFor(db, storedFilesTwin().files)
  const notices = new ConversationNoticeService({ conversations: () => db.engine.getConversations(), append: (ownerId, conversationId, message) => db.engine.appendNotice(ownerId, conversationId, message), told: notifyConversationNotice(site.io) })
  api.use('/projects', designsRouter({ designs: new DesignService({ db, book: designBook, notices, changed: notifyGroveChanged(site.io) }), projectReach }))
  api.use('/conversations', conversationsRouter({
    db,
    ownedConversations: async (userId) => (await db.engine.getConversations()).filter((conversation) => conversation.ownerId === userId),
    ownedTrees: async (userId) => (await db.projects.getTrees()).filter((tree) => tree.ownerId === userId),
    ownedProjects: async (userId) => (await db.projects.getProjects()).filter((project) => project.ownerId === userId),
    workspaces: { conclude: async () => undefined },
    turns,
    read: notifyRoomRead(site.io),
    binding: conversationBinding(db),
    ...(given.attachable ? { attachable: given.attachable } : {}),
  }))
  const unreached = {} as never
  const models = new ModelService(db, { getAll: async () => [] } as unknown as AppService, unreached, unreached, { read: async () => undefined }, DATA_KEY)
  const treeModels = new TreeModelsService({ store: db.projects, models, agentOf: treeAgentsFrom(registry), machineProblems: new OwnersMachines(db.machines).problems, groups: platformGroups })
  const groveRuns = new GroveRunService({
    store: db,
    launcher: createGroveLauncher({
      hidden: (ownerId) => extensions.hidden(ownerId),
      runs,
      client: () => temporal.client.workflow,
      agentFor: async (ownerId, treeId) => {
        const tree = (await db.projects.getTrees()).find((entry) => entry.id === treeId && entry.ownerId === ownerId)
        return groveAgentOf(await resolveTreeType(db.projects, ownerId, tree?.type))
      },
      leafRun: async (leafId) => (await db.projects.getLeaves()).find((leaf) => leaf.id === leafId)?.runId,
      modelFor: (ownerId, treeId, agentSlug) => treeModels.modelFor(ownerId, treeId, agentSlug),
      projectOf: async (ownerId, treeId) => (await db.projects.getTrees()).find((entry) => entry.id === treeId && entry.ownerId === ownerId)?.projectIds?.[0],
    }),
  })
  const treeWorkspaces = { state: async () => 'none' as const, release: async () => ({ saved: false as const, why: 'a tree with no sandbox has nothing to save', empty: true as const }) }
  const groveDeletion = new GroveDeletionService({ store: db, workflows: { stop: (workflowId) => bridge.cancelIfRunning(workflowId) }, workspaces: treeWorkspaces })
  const groveOrder = new GroveOrderService({ store: db.projects })
  api.use('/trees', treesRouter({ db, order: groveOrder, home: treeHome, workspaces: treeWorkspaces, runs: groveRuns, models: treeModels, deletion: groveDeletion }))
  const plans = new PlanService({
    store: db.projects,
    adopter: bridge,
    stories: async (ownerId) => (await db.projects.getLeaves()).filter((leaf) => leaf.ownerId === ownerId).map((leaf) => ({ id: leaf.id, title: leaf.title, status: leaf.status })),
  })
  const asked = new AskedWorkService({
    store: db.projects,
    plans,
    agentRuns: async (ownerId, agent) => (await registry.runnable(ownerId, agent)) !== undefined,
  })
  api.use('/trees', askedWorkRouter({ asked, changed: notifyGroveChanged(site.io) }))
  api.use('/plans', plansRouter({ plans, grove: db.projects }))
  api.use('/branches', branchesRouter({ db: db.projects, deletion: groveDeletion, order: groveOrder }))
  api.use('/', boardRouter({ db: db.projects, items: new GroveItemService({ store: db.projects }), projectReach, changed: notifyGroveChanged(site.io) }))
  api.use('/', storyReadsRouter({
    db: db.projects,
    reads: new StoryReads({
      procedureOfRun: (ownerId, runId) => copies.procedureOfRun(ownerId, runId),
      vocabulary: async (ownerId) => (await extensions.list(ownerId)).map((state) => state.extension),
      endings: (ownerId, runIds) => db.engine.getRunEndings(ownerId, runIds),
      documents: outsideThisTier<DocumentService>('Gitea'),
      treeTypes: (ownerId) => db.projects.getTreeTypes(ownerId),
      registry,
    }),
    aboutBuilds: (turnId) => db.engine.turnAboutBuilds(turnId),
  }))
  api.use('/leaves', leavesRouter({ db: db.projects, runs: groveRuns, deletion: groveDeletion }))
  api.use('/tree-types', treeTypesRouter({
    db,
    agents: async (ownerId) => (await registry.agents(ownerId)).map((agent) => agent.slug),
    ownNamespaces: ownNamespacesFrom(db.infrastructure),
  }))
  api.use('/secret-requests', secretRequestsRouter({ secrets: new SecretRequestService({ store: db.projects, vault: outsideThisTier('Infisical') }) }))
  return { machines, temporal, bridge, clusters, runs, registry, agents, channels, projectReach, root, models, groveRuns, designBook }
}

export interface ReleasesSide {
  exposed: { deploymentId: string; mode: string }[]
}

export function releasesOf(site: Site, side: ProjectsSide): ReleasesSide {
  const { api, db } = site
  const gitea = outsideThisTier<GiteaService>('Gitea')
  const slots = outsideThisTier<SlotCluster>('the release slots on a cluster')
  const clusterById = (id: string) => side.clusters.getByIdUnscoped(id)
  const how = async (project: ProjectMetadata) => releaseHowOf(project, await treeTypeOfProject(db.projects, project), true)
  const exposed: ReleasesSide['exposed'] = []
  const releases = new OdooReleaseService({ dependencies: new DependencyStates({ process: 'backend', described: ['mongo', 'temporal'] }),
    store: db,
    decide: releaseDecider({ trees: db.projects, changed: changesIn(gitea) }),
    runs: engineReleaseRuns({ runs: side.runs, client: () => side.temporal.client.workflow }),
    how,
    chartAt: (owner, repo, commit) => gitea.getRawFile(owner, repo, CHART_FILE, commit).then((found) => found !== null),
    io: site.io,
    releaseWhen: async (project) => (await treeTypeOfProject(db.projects, project))?.releaseWhen,
    clusterById,
  })
  const settings = new ReleaseSettings({
    agents: async (ownerId) => (await side.agents.agents(ownerId)).map((agent) => ({ slug: agent.slug, name: agent.name, description: agent.description })),
    procedureOf: async (ownerId, slug) => (await side.registry.runnable(ownerId, slug))?.procedure,
    treeTypes: (ownerId) => db.projects.getTreeTypes(ownerId),
    saveTreeType: (type) => db.projects.saveTreeType(type),
    projects: () => db.projects.getProjects(),
    saveProject: (project) => db.projects.saveProject(project),
    typeOfProject: (project) => treeTypeOfProject(db.projects, project),
    hasChart: async (project) => Boolean(project.giteaOwner && project.giteaRepo && (await gitea.getRawFile(project.giteaOwner, project.giteaRepo, CHART_FILE, 'main')) !== null),
  })
  api.use('/release-settings', releaseSettingsRouter({ settings }))
  api.use('/projects', projectAppRouter({
    apps: new ProjectAppService({
      deployments: () => db.infrastructure.getDeployments(),
      expose: async (deploymentId, mode) => {
        exposed.push({ deploymentId, mode })
        await db.infrastructure.saveDeploymentInfo(mode === 'local' ? { id: deploymentId, localExposureUrl: `http://${deploymentId}.localhost` } : { id: deploymentId, publicExposureUrl: `https://${deploymentId}.koala.test` })
      },
    }),
    projectReach: side.projectReach,
  }))
  const customizations = new CustomizationsService({
    projects: () => db.projects.getProjects(),
    clusterById,
    how,
    cluster: slots,
    adapters: { [ODOO_RELEASE_ADAPTER.id]: ODOO_RELEASE_ADAPTER },
    trees: () => db.projects.getTrees(),
    branches: () => db.projects.getBranches(),
    leaves: () => db.projects.getLeaves(),
    tasks: (ownerId) => db.projects.getTasks(ownerId),
    savePlan: (proposal) => db.projects.savePlanProposal(proposal),
    treeTypeOf: async (project) => (await treeTypeOfProject(db.projects, project))?.id ?? ODOO_TREE_TYPE,
  })
  api.use('/projects', customizationsRouter({ customizations, projectReach: side.projectReach, channelOf: async (project) => (await side.channels.ensure(project))?.id }))
  const imports = new ClientImportService({
    projects: () => db.projects.getProjects(),
    saveProject: (patch) => db.projects.saveProjectInfo(patch),
    clusterById,
    adapterOf: async (project) => ((await how(project)).app === ODOO_RELEASE_ADAPTER.id ? ODOO_RELEASE_ADAPTER : undefined),
    cluster: slots,
    odooVersion: async (project) => {
      const tree = (await db.projects.getTrees()).find((entry) => entry.ownerId === project.ownerId && entry.projectIds?.[0] === project.id)
      return tree?.version ? projectMajor(tree.version) : undefined
    },
    latestBuild: async (project) => latestBuildOf(await db.releases.getPipelineRuns(), project.id),
    releases,
  })
  api.use('/projects', clientImportRouter({ imports, projectReach: side.projectReach }))
  api.use('/projects', releasesRouter({ releases, projectReach: side.projectReach, signIns: () => { throw new Error('a project\'s sign-ins are read from Infisical, which the integration tier never reaches') } }))
  return { exposed }
}
