#!/usr/bin/env node
import { DependencyDownError, QUEUES, isOff, reachingMemoryIndex, saidFailures } from './platform/index.js';
import { dependencyFetch } from '@koala/engine-core/http';
import { machineChoiceProblem, accountDefaultOf, recordedMachine } from './machines/index.js';
import { catalogueOf, AutoModeService, mcpReachFrom, extensionServiceFor, RunGrantService, RunTokens, revokeRunSignal, WorkspaceBuildService, hostedMcpUrl } from './engine/index.js';
import { indexerFrom, indexingFrom, indexOnRecovery, indexPendingMemories, searcherFrom } from './memory/index.js';
import { startOnceQuiet } from './engine-host/grove-launcher.js';
import { SHIPPED_DEPENDENCIES } from './extensions/workspace-dependencies.js';
import path from 'path';
import { koalasClusterFor, GiteaService, projectSecretsFor, ProjectChannelService, ODOO_TREE_TYPE, treeTypeOfProject, giteaUsernameFor, ProjectRepoService, createSecretVault, treeTypeChoices, treeLanguageFrom, treeExtrasFrom, dependencyNamespaceFrom, ownNamespacesFrom, renderStarterFiles, groveAgentOf, resolveTreeType, versionVars, TreeHomeService, webhookUrlAt, ProjectPeopleAtRoot, type GroveRunLauncher } from './projects/index.js';
import { cancelIfRunning, createDatabase, createWorkerLogger, temporalTlsProblem, principalOf, claimSettingsFrom, getTemporalClient, resolveOwnersWith, refuseWorkWith, deletingMarksIn, carryingTrace, telemetrySettings, AccessRevocations, BrowserSessions, publicAddressProblem, encryptValue, engineWorkerSettingsFrom, connectTemporalAs, keepPayloadsIn, SettingsError, type Database, type EngineWorkerSettings, type DependencyStates } from './platform/index.js';
import { rootSignInFor, workerAppSignIn } from './instances/wiring/sign-in.js';
import { createWorkspaceRepoResolver, treeOfWorkspace } from './engine-host/sandboxes/workspace-repos.js';
import dotenv from 'dotenv';
import { Runtime, type Worker } from '@temporalio/worker';
import { dirname, resolve } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

import { createPlanAdoption } from './engine-host/plan-adoption.js';
import { InfisicalService, HeadscaleService, AppJobs, deployProjectBuild, planAppDeploy, sharedClusterProxy, InfrastructureService, terraformPlacesFor, ClusterService, clusterAccessFrom, ownClusterAnswers, reportHuggingFaceTo, visibleAppSpecs, resolveBindings, serveHealth } from './infrastructure/index.js';
import { createModelService, createToolCallParsers } from './models/wiring/model-wiring.js';
import { createAccountRemovalActivities, removalMeshFor, temporalAccountProjects } from './activities/RemoveAccountActivities.js';
import { createProjectRemovalActivities, type AppTeardown } from './activities/RemoveProjectActivities.js';
import { DESTROY_QUEUE } from './activities/app-destroy-started.js';
import { createProjectDeletionActivities, deletionToldThrough, temporalProjectArchive, temporalProjectWork } from './activities/DeleteProjectActivities.js';
import { createCheckReleases, createReleaseBrowserTestActivities, namespacedCluster } from './activities/ReleaseBrowserTestsActivity.js';
import { createSlotCluster } from './extensions/releases/slot-cluster.js';
import { releaseSignInOf } from './extensions/releases/release-sign-in.js';
import { CustomizationsService } from './releases/services/CustomizationsService.js';
import { releaseHowOf, projectChoicesPatch, type ClientImport } from './releases/index.js';
import { ODOO_RELEASE_ADAPTER } from './extensions/odoo/release-adapter.js';
import { syncVaultFromProject } from './extensions/releases/vault-sync.js';
import { deploySettledOn } from './extensions/releases/deploy-ending.js';
import type { ImageDeploys } from './extensions/releases/operations/handlers.js';
import type { Client } from '@temporalio/client';
import { provisionPiecesOn } from './extensions/provision/pieces.js';
import { Context as ActivityContext } from '@temporalio/activity';
import { createCheckProgressActivity, createCheckRunActivities } from './activities/CheckRunActivities.js';
import { createWorkspaceProjectActivities } from './activities/WorkspaceProjectActivity.js';
import { withSeedBundle } from './engine-host/sandboxes/seed-bundle.js';
import { bearerApi, scriptedModelBase, httpCheckAccess } from './checks/index.js';
import { labelValue } from './engine-host/sandboxes/workspace.js';
import { itSays, wasReported } from './eval/level2/reported.js';
import { createProcedureExecutor } from './engine-host/nodes/index.js';
import { collectorSink } from './monitoring/index.js';
import { checkServices } from './platform/wiring/dependencies.js';
import { monitoringServiceFor } from './monitoring/wiring/monitoring.js';
import { runCancelledVia, runEndedVia } from './engine-host/temporal/run-cancellation.js';
import { createKubeRunner, onKoalasCluster } from './engine-host/sandboxes/kube.js';

import { createEventBus } from '@koala/agent-engine';
import type { MachineChoice } from '@koala/agent-engine/procedure';
import { createEngineActivities, createEffortTracker, createEngineHost, PoisoningWatch, storesFromDatabase, DEFAULT_ENGINE_TASK_QUEUE, type Task, type MergeArgs, type RecordTracesArgs } from './engine-host/index.js';
import { createHostNodes, hostNodesFor } from './engine-host/nodes/index.js';
import { buildWebTools } from './engine/wiring/web-tools.js';
import { createGroveLauncher } from './engine-host/grove-launcher.js';
import { createRunStarter } from './engine-host/registries/run-starter.js';
import { conversationBinding } from './engine-host/conversation-binding.js';
import { storedFilesFor } from './files/wiring/files.js';
import { bindChatWithItsFiles } from './files/index.js';
import { treeOfGroveRun, workflowOfRun } from './engine-host/temporal/contracts.js';
import { TreeModelsService, treeAgentsFrom } from './models/index.js';
import { platformGroups } from './extensions/installed.js';
import { ignore } from '@koala/engine-core/failures';
import { startTelemetry } from '@koala/engine-core/telemetry-sdk';
import { watchedWorker } from './worker-program.js';
import { backendWorker, keptRunning } from './worker-interceptors.js';
import { temporalWorkflowStarter } from './engine-host/temporal/workflow-starter.js';
import type { WorkflowStarter } from './engine-host/registries/run-starter.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

const logger = createWorkerLogger('engine-worker');

type BuildDeploy = Parameters<typeof deployProjectBuild>[0];

export interface BuiltImageDeps extends Omit<BuildDeploy, 'jobs'> {
  client: () => Promise<Pick<Client, 'workflow'>>;
  logDir: string;
}

export function deployBuiltImage(deps: BuiltImageDeps): ImageDeploys['deploy'] {
  return async (projectId, pipelineRunId) => {
    const project = (await deps.db.projects.getProjects()).find((entry) => entry.id === projectId);
    const run = (await deps.db.releases.getPipelineRuns()).find((entry) => entry.id === pipelineRunId);
    if (!project || !run) throw new Error(project ? `the build ${pipelineRunId} is gone` : `the project ${projectId} is gone`);
    const client = await deps.client();
    const jobs = new AppJobs({ db: deps.db, client: () => client, handOver: deps.handOver, clusterById: deps.clusterById, logDir: deps.logDir, told: () => undefined });
    const started = await deployProjectBuild({ db: deps.db, jobs, masterKey: deps.masterKey, clusterById: deps.clusterById, handOver: deps.handOver, toolCalling: deps.toolCalling }, project, run);
    if (started.waiting) throw new DependencyDownError('temporal', started.waiting.since, started.waiting.reason);
    return { workflowId: started.workflowId };
  };
}

export async function buildActivities(settings: EngineWorkerSettings, dependencies: DependencyStates, db: Database = createDatabase({ mongo: settings.mongo, dataKey: settings.keys.data })) {
  const { keys, tenant } = settings;
  db.reportReachTo(dependencies);
  await db.init();
  resolveOwnersWith(async (owner) => (await db.accounts.getUserById(owner))?.space?.person ?? owner);
  refuseWorkWith(deletingMarksIn(db));

  const models = createModelService({ db, dataKey: keys.data, role: settings.role, clusters: settings.clusters, infra: new InfrastructureService(terraformPlacesFor({ off: 'the engine worker runs no Terraform; the cluster worker does' }, settings.dataDir)), endpointRules: { scriptedBase: scriptedModelBase(tenant.checksApi), lab: settings.lab }, dependencies });
  const clusterAccess = clusterAccessFrom(settings.clusters, { role: settings.role.role, clusters: db.infrastructure, dataKey: keys.data });
  clusterAccess.reportTo(dependencies);
  const toolCalling = createToolCallParsers({
    db,
    dataKey: keys.data,
    huggingFaceUrl: settings.tests.huggingFaceUrl,
    dependencies,
    clusterAccess,
    probeClusterId: koalasClusterFor(settings.clusters.here),
  });
  const web = await buildWebTools({ settings: tenant.webTools, dependencies });

  const giteaAt = tenant.gitea;
  const imageRegistry = tenant.registry;
  const gitea = new GiteaService(keys.data, giteaAt, { dataDir: settings.dataDir, registryPullHost: tenant.registryPullHost, reportsTo: dependencies });
  const infisical = new InfisicalService(keys.data, tenant.infisical, settings.dataDir, dependencies);
  if (isOff(settings.pod)) throw new Error(`the engine worker makes Gitea tokens, which carry the pod that made them: ${settings.pod.off}`);
  const projectRepos = new ProjectRepoService(db, gitea, keys.data, async (projectId) => webhookUrlAt(giteaAt.reachesKoalaAt, projectId), { defaultCluster: koalasClusterFor(settings.clusters.here), process: settings.pod, refusals: dependencies });
  const treeHome = new TreeHomeService({
    treeTypes: (ownerId) => db.projects.getTreeTypes(ownerId),
    projects: () => db.projects.getProjects(),
    createProject: (ownerId, project) => projectRepos.createProject(ownerId, project),
    starter: async (type, tree) => renderStarterFiles(type.files, { projectName: tree.name, registryHost: await gitea.getRegistryHost(), ...versionVars(type, tree) }),
    saveTree: (tree) => db.projects.saveTree(tree),
    secrets: projectSecretsFor({ db: db.projects, backend: infisical, readToken: async (ownerId) => (await projectRepos.mintReadToken(ownerId)).token }),
    saveNeeds: (project, needs) => db.projects.saveProjectInfo({ id: project.id, needs }),
    channel: (project) => new ProjectChannelService({
      conversation: (ownerId, id) => db.engine.getConversation(ownerId, id),
      save: (conversation) => db.engine.saveConversation(conversation),
      bind: bindChatWithItsFiles(db),
      trees: () => db.projects.getTrees(),
      saveProjectInfo: (entry) => db.projects.saveProjectInfo(entry),
    }).ensure(project),
  });
  const clusterService = new ClusterService(db, clusterAccess, { instanceOwnerId: settings.role.instance?.ownerId });
  const handOver = (id: string) => clusterService.access.handOver(id);
  const clusterById = (id: string) => clusterService.getByIdUnscoped(id);
  const onKoala = onKoalasCluster(clusterAccess, () => clusterAccess.own().clusterId);
  const sandboxKube = createKubeRunner(onKoala);
  const instanceFiles = storedFilesFor({ db, holdOpen: (tx, projectId) => db.projects.holdOpenIn(tx, projectId), minio: tenant.minio, workflows: async () => (await getTemporalClient()).workflow, engineTaskQueue: DEFAULT_ENGINE_TASK_QUEUE, dataDir: settings.dataDir, dependencies });
  const vault = createSecretVault({
    backend: infisical,
    minters: { readToken: async (ownerId) => (await projectRepos.mintReadToken(ownerId)).token },
  });
  const extensions = extensionServiceFor(db);
  const checksApi = tenant.checksApi;
  const checks = httpCheckAccess(async (who) => carryingTrace(bearerApi(checksApi, () => runTokens.bearerFor(who.grantId))));
  const memoryIndex = reachingMemoryIndex(tenant.memoryIndex, dependencies, dependencyFetch);
  const engineStores = storesFromDatabase(db, { ...indexingFrom(memoryIndex), search: searcherFrom(memoryIndex) });
  const catchUpIndex = () => indexPendingMemories({ list: (ownerId) => db.memory.getMemories(ownerId), save: (item) => db.memory.saveMemory(item), index: indexerFrom(memoryIndex) });
  indexOnRecovery(dependencies, catchUpIndex);
  void catchUpIndex().catch((err: Error) => console.warn(`[memory] the memories written while the index was down wait for its next answer: ${err.message}`));
  const growers: { launcher?: GroveRunLauncher } = {};
  const groving = (): GroveRunLauncher => {
    if (!growers.launcher) throw new Error('the grove launcher is not ready yet');
    return growers.launcher;
  };
  const activityBeat = (detail?: unknown) => { try { ActivityContext.current().heartbeat(detail); } catch { return; } };
  const builders: { service?: WorkspaceBuildService } = {};
  const releaseBrowser = createReleaseBrowserTestActivities({
    cluster: namespacedCluster(clusterService.access, () => gitea.registryLogin()),
    specs: async () => gitea,
    keep: (ownerId, runId, files) => instanceFiles.artifacts.put(ownerId, runId, files),
  });
  const customizations = new CustomizationsService({
    projects: () => db.projects.getProjects(),
    clusterById,
    how: async (project) => releaseHowOf(project, await treeTypeOfProject(db.projects, project), true),
    cluster: createSlotCluster({ access: clusterService.access, repo: async () => gitea, registry: () => gitea.registryLogin(), syncVault: syncVaultFromProject(infisical, { mongo: settings.mongo, dataKey: keys.data }) }),
    adapters: { [ODOO_RELEASE_ADAPTER.id]: ODOO_RELEASE_ADAPTER },
    trees: () => db.projects.getTrees(),
    branches: () => db.projects.getBranches(),
    leaves: () => db.projects.getLeaves(),
    tasks: (ownerId) => db.projects.getTasks(ownerId),
    savePlan: (proposal) => db.projects.savePlanProposal(proposal),
    treeTypeOf: async (project) => (await treeTypeOfProject(db.projects, project))?.id ?? ODOO_TREE_TYPE,
  });
  const engineRole = settings.role;
  const rootSignIn = rootSignInFor({
    role: engineRole, client: settings.client, keys, db, revocations: new AccessRevocations(), publicUrl: settings.publicUrl,
    sessions: new BrowserSessions({ store: db.platform, secret: keys.session, securedFor: () => true }),
    dependency: saidFailures('the engine worker', (line) => logger.warn(`[sign-in] ${line}`)),
  });
  const instance = engineRole.instance;
  const peopleOfProjects = instance && rootSignIn
    ? new ProjectPeopleAtRoot({ rootUrl: instance.rootUrl, instanceId: instance.id, token: () => rootSignIn.serviceToken() }, (err) => dependencies.failed('root', err))
    : { none: `${engineRole.role} keeps no people on its projects; root keeps the people of each person's Koala` };
  const monitoring = monitoringServiceFor({ db, clusters: clusterService, proxy: sharedClusterProxy(clusterAccess) });
  const runTokens = new RunTokens({ store: db.engine, root: rootSignIn ?? { none: `${engineRole.role} runs no runs of a person, so it holds no run tokens` }, dataKey: keys.data, log: (message) => logger.warn(`[run-tokens] ${message}`), refusals: dependencies });
  const runGrants = new RunGrantService({ store: db.engine, tokens: runTokens, signalRevoked: revokeRunSignal(() => temporal.workflow) });
  const poisoning = new PoisoningWatch({
    store: db.engine,
    personText: async (ownerId, conversationId) => (conversationId
      ? ((await db.engine.getConversation(ownerId, conversationId))?.messages ?? []).filter((message) => message.role === 'user').map((message) => message.content).join('\n')
      : ''),
    seal: (text) => encryptValue(text, keys.data),
    log: (message) => logger.warn(message),
  });
  const host = createEngineHost({
    poisoning,
    runGrants: {
      check: (grantId, tool, projectId) => runGrants.check(grantId, tool, projectId),
      grant: (id) => runGrants.grant(id),
      keepHandover: (ownerId, runId, handover) => runGrants.keepHandover(ownerId, runId, handover),
    },
    files: {
      files: instanceFiles.fileService,
      projects: async (ownerId) => (await db.projects.getProjects()).filter((project) => project.ownerId === ownerId),
      projectOfTree: async (ownerId, treeId) => (await db.projects.getTrees()).find((tree) => tree.id === treeId && tree.ownerId === ownerId)?.projectIds?.[0],
      projectOfConversation: async (ownerId, conversationId) => (await db.engine.getConversation(ownerId, conversationId))?.projectId,
    },
    dependencies: async (ownerId) => catalogueOf(SHIPPED_DEPENDENCIES, await db.engine.getWorkspaceDependencies(ownerId)),
    accountDefault: async (ownerId) => accountDefaultOf(await db.accounts.getUserById(ownerId)),
    customizations,
    monitoring: {
      monitoring,
      rules: (ownerId) => db.monitoring.getAlertRules(ownerId),
      viewer: async (ownerId) => principalOf((await db.accounts.getUserById(ownerId)) ?? { id: ownerId }, claimSettingsFrom(engineRole)),
    },
    treeModels: {
      describe: (ownerId, treeId) => treeModels.describe(ownerId, treeId),
      problem: (ownerId, treeId, agent, modelId) => treeModels.problem(ownerId, treeId, agent, modelId),
    },
    releases: {
      signIn: releaseSignInOf(workerAppSignIn({ role: settings.role, root: rootSignIn, db, dataKey: keys.data, dependency: dependencies })),
      cluster: createSlotCluster({ access: clusterService.access, repo: async () => gitea, registry: () => gitea.registryLogin(), syncVault: syncVaultFromProject(infisical, { mongo: settings.mongo, dataKey: keys.data }), beat: activityBeat }),
      adapters: { [ODOO_RELEASE_ADAPTER.id]: ODOO_RELEASE_ADAPTER },
      releases: { list: (ownerId, projectId) => db.releases.getOdooReleases(ownerId, projectId), save: (release) => db.releases.saveOdooRelease(release) },
      browserTests: (request) => releaseBrowser.ReleaseBrowserTestsActivity(request),
      images: {
        deploy: deployBuiltImage({
          db, client: getTemporalClient, masterKey: keys.data, toolCalling, logDir: path.join(settings.dataDir, 'logs'),
          clusterById, handOver,
        }),
        settled: deploySettledOn(getTemporalClient),
      },
    },
    provision: {
      records: db.infrastructure,
      pieces: provisionPiecesOn({ client: getTemporalClient, queue: QUEUES.cluster }),
    },
    publishedWorkspaces: { get: (ownerId: string, treeId: string) => db.engine.getPublishedWorkspace(ownerId, treeId), save: (workspace) => db.engine.savePublishedWorkspace(workspace) },
    readRepoFile: async (ownerId: string, repo: string, path: string, ref: string) => (await projectRepos.readDocument(ownerId, repo, path, ref))?.content,
    writeRepoFile: (ownerId, repo, path, content, message, branch) => projectRepos.putDocument(ownerId, repo, path, content, message, branch),
    workspaceBuild: async (ownerId, treeId, commit) => {
      if (!builders.service) throw new Error('the workspace builder is not ready yet');
      return builders.service.start(ownerId, treeId, commit);
    },
    treeLanguage: treeLanguageFrom(db.projects),
    treeExtras: treeExtrasFrom(db.projects, dependencyNamespaceFrom(db.infrastructure), ownNamespacesFrom(db.infrastructure)),
    artifacts: { keep: (ownerId, runId, files) => instanceFiles.artifacts.put(ownerId, runId, files) },
    checks,
    documents: { push: (request) => projectRepos.pushDocuments(request), pull: (request) => projectRepos.pullDocuments(request), merge: (request) => projectRepos.mergeDocuments(request), pushBranch: (request) => projectRepos.pushBranch(request), pullBranch: (request) => projectRepos.pullBranch(request), deleteBranch: (request) => projectRepos.deleteBranch(request) },
    repoFor: createWorkspaceRepoResolver({ trees: () => db.projects.getTrees(), projects: () => db.projects.getProjects(), accountOf: async (ownerId) => (await db.projects.getGiteaAccount(ownerId))?.username }),
    hidden: (ownerId: string) => extensions.hidden(ownerId),
    published: (ownerId: string) => extensions.groups(ownerId),
    models,
    stores: { ...engineStores, grove: { ...engineStores.grove, growing: { start: (ownerId, treeId) => startOnceQuiet(groving(), ownerId, treeId), status: (treeId) => groving().groveRunStatus(treeId) } } },
    vault,
    egressSecret: keys.egress,
    projects: {
      projects: { list: () => db.projects.getProjects() },
      trees: { list: () => db.projects.getTrees() },
      binding: async (ownerId, conversationId) => {
        const conversation = await db.engine.getConversation(ownerId, conversationId);
        return conversation ? { treeId: conversation.treeId, projectId: conversation.projectId } : undefined;
      },
      runs: () => db.releases.getPipelineRuns(),
      deployments: () => db.infrastructure.getDeployments(),
      releases: (ownerId, projectId) => db.releases.getOdooReleases(ownerId, projectId),
      clusters: (ownerId) => clusterService.clustersOwnedBy(ownerId),
      ownClusterId: () => clusterService.ownClusterId(),
      appTypes: async (ownerId) => visibleAppSpecs(await db.infrastructure.getAppSpecs(), ownerId)
        .map((spec) => ({ id: spec.id, builtIn: spec.builtIn, ...(spec.label ? { label: spec.label } : {}), ...(spec.uiDefaults?.strategies ? { strategies: spec.uiDefaults.strategies } : {}) })),
      readPath: (project, path) => projectRepos.readPath(project, path),
      bindingCheck: async (ownerId, service, as) => {
        const dynamicTypes = await db.infrastructure.getBindingTypes().catch((err: Error) => {
          console.warn(`[bindings] the binding types people added could not be read, so only the built-in ones are checked: ${err.message}`);
          return [];
        });
        const { bindings, problems } = resolveBindings([{ service, ...(as ? { as } : {}) }], await db.infrastructure.getDeployments(), await db.infrastructure.getAppSpecs(), ownerId, { dynamicTypes });
        const binding = bindings[0];
        return binding ? { name: binding.name, type: binding.type } : { problem: problems[0] ?? `cannot bind to "${service}"` };
      },
      planDeploy: (config, ownerId) => planAppDeploy({
        db,
        masterKey: keys.data,
        clusterById,
        toolCalling,
      }, config, ownerId),
    },
    kube: {
      clusters: (ownerId) => clusterService.clustersOwnedBy(ownerId),
      ownClusterId: () => clusterService.ownClusterId(),
      deployments: () => db.infrastructure.getDeployments(),
      kubectl: (cluster, argv) => clusterAccess.kubectl(cluster.id, argv),
      principal: async (ownerId) => principalOf((await db.accounts.getUserById(ownerId)) ?? { id: ownerId }, claimSettingsFrom(engineRole)),
      openNamespaces: async (ownerId, conversationId) => (await db.engine.getConversation(ownerId, conversationId))?.platformNamespaces ?? [],
      accessRequests: {
        list: (ownerId, conversationId) => db.infrastructure.getAccessRequests(ownerId, conversationId),
        save: (request) => db.infrastructure.saveAccessRequest(request),
      },
    },
    mcpHostedUrl: hostedMcpUrl({ deployments: () => db.infrastructure.getDeployments(), probeUrl: mcpReachFrom({ access: clusterAccess, clusterById: (id) => clusterService.getByIdUnscoped(id) }).url, urlProblem: publicAddressProblem }),
    ...(web ? { web } : {}),
    cluster: onKoala,
    registry: imageRegistry,
    reportsTo: dependencies,
    registryAccount: async () => ({ owner: gitea.adminUsername, ...(await gitea.getAdminCredentials()) }),
    registryPushToken: async () => {
      const token = await gitea.createDeployToken();
      return { username: gitea.adminUsername, password: token.token, name: token.name };
    },
    revokeRegistryPushToken: (name: string) => gitea.revokeToken(name),
    registryLogin: () => gitea.registryLogin(),
    onLeak: (runId, ageMs) => {
      logger.warn(`[engine] sandbox for ${runId} was still up ${Math.round(ageMs / 60_000)}m after it started, though its run has ended — tearing it down`);
    },
    runEnded: runEndedVia(() => getTemporalClient(), dependencies),
  });
  const { registry, endpoints, environments, tools } = host;
  const autoMode = new AutoModeService({ store: db, agentExists: async (ownerId, slug) => Boolean(await registry.agent(ownerId, slug)) });
  const treeModels = new TreeModelsService({
    store: db.projects,
    models,
    agentOf: treeAgentsFrom(registry),
    machines: async (ownerId) => (await db.machines.getLocalAgentDevices())
      .filter((device) => device.ownerId === ownerId)
      .map((device) => ({ id: device.id, ...recordedMachine(device) })),
    groups: platformGroups,
  });
  const machineProblem = async (ownerId: string, choice: MachineChoice): Promise<string | undefined> => {
    const device = (await db.machines.getLocalAgentDevices()).find((one) => one.id === choice.deviceId && one.ownerId === ownerId);
    return machineChoiceProblem(device ? recordedMachine(device) : undefined, choice.agent, { waitsToConnect: true, model: choice.model });
  };
  let workflowStarter: WorkflowStarter | undefined;
  const principalOfOwner = async (ownerId: string) => principalOf((await db.accounts.getUserById(ownerId)) ?? { id: ownerId }, claimSettingsFrom(engineRole));
  const runStarter = createRunStarter({
    principal: principalOfOwner,
    grants: runGrants,
    registry,
    workflows: () => workflowStarter,
    binding: conversationBinding(db),
    machines: machineProblem,
    models,
  });
  builders.service = new WorkspaceBuildService({ runs: runStarter, trees: () => db.projects.getTrees(), hidden: (ownerId: string) => extensions.hidden(ownerId) });
  growers.launcher = createGroveLauncher({
    hidden: (ownerId: string) => extensions.hidden(ownerId),
    runs: runStarter,
    client: () => temporal.workflow,
    agentFor: async (ownerId: string, treeId: string) => {
      const tree = (await db.projects.getTrees()).find((entry) => entry.id === treeId && entry.ownerId === ownerId);
      return groveAgentOf(await resolveTreeType(db.projects, ownerId, tree?.type));
    },
    leafRun: async (leafId: string) => (await db.projects.getLeaves()).find((leaf) => leaf.id === leafId)?.runId,
    modelFor: (ownerId, treeId, agentSlug) => treeModels.modelFor(ownerId, treeId, agentSlug),
    projectOf: async (ownerId: string, treeId: string) => (await db.projects.getTrees()).find((entry) => entry.id === treeId && entry.ownerId === ownerId)?.projectIds?.[0],
  });

  const sweeper = setInterval(() => {
    host.runEnvironments.sweep().catch((err: Error) => {
      logger.warn(`[engine] the sandbox sweep could not ask Temporal which runs ended, so it removes none this time: ${err.message}`);
    });
  }, 10 * 60_000);
  sweeper.unref();

  const bus = createEventBus();
  bus.subscribe((event) => {
    if (event.type === 'thinking' || event.type === 'content') return;
    logger.info(`[engine] ${event.runId} ${event.type}`);
  });

  const hostNodes = hostNodesFor(createHostNodes(host.services), ['activity', 'sandbox']);

  const engine = createEngineActivities({
    grants: runGrants,
    grantFor: async (ownerId, runId) => (await runGrants.issueOnce({ ownerId, runId, principal: await principalOfOwner(ownerId), startedBy: 'person' })).id,
    neverStarted: (runId) => runGrants.neverStarted(runId),
    registry,
    endpoints,
    environments,
    tools,
    hostNodes,
    runCancelled: runCancelledVia(() => getTemporalClient(), dependencies),
    tasks: {
      list: (ownerId: string) => db.projects.getTasks(ownerId),
      save: (task: Task) => db.projects.saveTask(task),
    },
    treeWorkspaces: host.treeWorkspaces,
    ...(host.machineWork ? { machineWork: host.machineWork } : {}),
    machineName: async (ownerId, deviceId) => (await db.machines.getLocalAgentDevices()).find((device) => device.id === deviceId && device.ownerId === ownerId)?.name,
    conversationWorkspaces: host.conversationWorkspaces,
    conversationAgent: async (ownerId, conversationId) => (await db.engine.getConversation(ownerId, conversationId))?.agentSlug,
    allowedTools: async (ownerId, conversationId) => (await db.engine.getConversation(ownerId, conversationId))?.allowedTools ?? [],
    autoMode: (args) => autoMode.unasked({ ...args, treeId: args.workspaceRunId ? treeOfWorkspace(args.workspaceRunId) : undefined }),
    machineProblem,
    treeModel: async (ownerId, turnId, agentSlug) => {
      const treeId = treeOfGroveRun(turnId);
      return treeId ? treeModels.modelFor(ownerId, treeId, agentSlug) : undefined;
    },
    plans: { list: (ownerId) => db.projects.getPlanProposals(ownerId) },
    planAdoption: createPlanAdoption({
      stores: {
        proposals: { get: (ownerId, id) => db.projects.getPlanProposal(ownerId, id), save: (proposal) => db.projects.savePlanProposal(proposal) },
        trees: { list: () => db.projects.getTrees(), save: (tree) => db.projects.saveTree(tree) },
        branches: { list: () => db.projects.getBranches(), save: (branch) => db.projects.saveBranch(branch) },
        leaves: { list: () => db.projects.getLeaves(), save: (leaf) => db.projects.saveLeaf(leaf) },
        tasks: { list: (ownerId) => db.projects.getTasks(ownerId), save: (task) => db.projects.saveTask(task) },
        conversations: { bind: bindChatWithItsFiles(db) },
      },
      treeWorkspaces: host.treeWorkspaces,
      environments: host.environments,
      // So a tree this adoption creates starts from its type's scaffold rather than an empty repo.
      treeTypes: (ownerId: string) => db.projects.getTreeTypes(ownerId),
      registryHost: imageRegistry.pull,
      homeTree: (tree) => treeHome.home(tree, { starter: false }),
      projectChoices: async (_ownerId, projectId, choices) => {
        const project = (await db.projects.getProjects()).find((entry) => entry.id === projectId);
        if (project) await db.projects.saveProjectInfo(projectChoicesPatch(project as { id: string; clientImport?: ClientImport }, choices, new Date().toISOString()));
      },
      stopRun: async (workflowId: string) => { await cancelIfRunning(temporal.workflow.getHandle(workflowId)); },
      ...(host.checkNeeds ? { checkNeeds: host.checkNeeds } : {}),
    }),
    grove: {
      trees: { list: () => db.projects.getTrees() },
      branches: { list: () => db.projects.getBranches() },
      leaves: { list: () => db.projects.getLeaves(), save: (leaf) => db.projects.saveLeaf(leaf) },
      tasks: { list: () => db.projects.getTasks() },
      // Where a run reads the stages its tree type names. Without this the worker sees no types at
      // all, and every stage quietly falls back to its default whatever the person chose.
      treeTypes: async (ownerId: string) => treeTypeChoices(await db.projects.getTreeTypes(ownerId), ownerId),
    },
    effort: createEffortTracker({
      models,
      registry,
      store: {
        save: (effort) => db.engine.saveRunEffort(effort),
      },
    }),
    traces: {
      record: ({ ownerId, runId, agentSlug, procedureId, procedureVersion, traces }: RecordTracesArgs) =>
        db.engine.saveRunTraces(traces.map((trace) => ({ ...trace, ownerId, runId, agentSlug, procedureId, procedureVersion }))),
    },
    merges: {
      run: async ({ children }: MergeArgs) => ({
        children: children.map((child) => ({ agent: child.agentId, outcome: child.outcome, outputs: child.outputs })),
      }),
    },
    bus,
  });

  const temporal = await getTemporalClient();
  workflowStarter = temporalWorkflowStarter(temporal.workflow);
  const projectWork = temporalProjectWork(async () => temporal);
  const appTeardown: AppTeardown = {
    clusterById,
    handOver,
    logFile: () => path.join(settings.dataDir, 'logs', `${Date.now()}-${Math.random().toString(36).slice(2)}-D4.log`),
    taskQueue: DESTROY_QUEUE,
  };
  const projectRemoval = createProjectRemovalActivities({
    store: db,
    apps: appTeardown,
    kube: sandboxKube,
    repositories: gitea,
    secrets: infisical,
    webhooks: projectRepos,
    artifacts: instanceFiles.artifacts,
    files: instanceFiles.fileService,
    memoryIndex: indexingFrom(memoryIndex),
  });
  return {
    ...engine,
    ...createAccountRemovalActivities({
      store: db,
      apps: appTeardown,
      work: projectWork,
      projects: temporalAccountProjects(async () => temporal, QUEUES.engine),
      kube: sandboxKube,
      repositories: gitea,
      mesh: removalMeshFor(engineRole, () => new HeadscaleService(keys.data, settings.mesh, settings.dataDir)),
      secrets: infisical,
      files: instanceFiles.storedFiles,
      memoryIndex: indexingFrom(memoryIndex),
    }),
    ...projectRemoval,
    ...createProjectDeletionActivities({ work: projectWork, removal: projectRemoval, archive: temporalProjectArchive(async () => temporal, db.projects, QUEUES.engine), told: deletionToldThrough(async () => temporal), people: peopleOfProjects }),
    ...createWorkspaceProjectActivities(db),
    ReleaseBrowserTestsActivity: releaseBrowser.ReleaseBrowserTestsActivity,
    ...createCheckRunActivities({
      store: db,
      indexing: indexingFrom(memoryIndex),
      api: (space, checkRunId) => carryingTrace(bearerApi(checksApi, () => runTokens.bearerForRun(checkRunId, space.id))),
      seedFiles: (ownerId, repo, files) => withSeedBundle(files, async (bundle) => {
        await projectRepos.pushDocuments({ ownerId, repo, describe: 'A check\'s conversation workspace', bundle });
      }),
      scripted: { base: scriptedModelBase(checksApi), dataKey: keys.data },
      ownClusterId: () => clusterService.ownClusterId(),
      releases: createCheckReleases({
        browser: releaseBrowser,
        cluster: namespacedCluster(clusterService.access, () => gitea.registryLogin()),
        project: async (id) => (await db.projects.getProjects()).find((project) => project.id === id),
        clusterById,
      }),
      signOutEverywhere: async (spaceId) => {
        await runGrants.revokeGrantsOf({ personId: spaceId, because: 'signed-out-everywhere' });
      },
      terminate: async (runId, reason) => {
        await temporal.workflow.getHandle(workflowOfRun(runId)).terminate(reason).catch((err: Error) => {
          console.warn(`[checks] the check could not kill ${runId} mid-turn, and judges the run as it ended: ${err.message}`);
        });
      },
      leftovers: {
        records: (ownerId) => db.accounts.accountLeftovers(ownerId),
        workspaces: async (ownerId) => {
          const listed = await sandboxKube(['get', 'namespace', '-l', `koala.dev/owner=${labelValue(ownerId)}`, '-o', 'name']);
          if (listed.exitCode !== 0) throw new Error(`the space's workspaces could not be listed: ${listed.stderr.trim() || `kubectl exited ${listed.exitCode}`}`);
          return listed.stdout.split('\n').map((line) => line.trim()).filter(Boolean);
        },
        giteaUser: (ownerId) => gitea.userExists(giteaUsernameFor(ownerId)),
      },
      reported: (run, says, answer) => wasReported(createProcedureExecutor(host.services, { registry: host.registry }), { runId: run.runId, ownerId: run.spaceId, agent: run.agent, modelId: run.modelId }, says, answer),
      says: (run, means, answer, index) => itSays(createProcedureExecutor(host.services, { registry: host.registry }), { runId: run.runId, ownerId: run.spaceId, agent: run.agent, modelId: run.modelId }, means, answer, index),
    }),
    ...createCheckProgressActivity(db.checks as never),
  };
}

export async function engineWorkerSetup(settings: EngineWorkerSettings, watch: typeof watchedWorker = watchedWorker) {
  logger.keepIn(settings.dataDir);
  const telemetry = startTelemetry(telemetrySettings(settings, 'koala-worker-engine'));
  const telemetryAccess = clusterAccessFrom(settings.clusters, { role: settings.role.role });
  const telemetryProxy = sharedClusterProxy(telemetryAccess);
  const koalasCluster = (): string => telemetryAccess.own().clusterId;
  telemetry.exportTo(collectorSink({ otlpEndpoint: settings.telemetry.otlpEndpoint, proxy: telemetryProxy, koalasCluster }));
  const dependencies = await watch(settings, telemetry, { proxy: telemetryProxy, koalasCluster });
  telemetryAccess.reportTo(dependencies);
  dependencies.checkWith('cluster', ownClusterAnswers(telemetryAccess));
  reportHuggingFaceTo(dependencies);
  checkServices(dependencies, { huggingFace: true, gitea: settings.tenant.gitea.url, infisical: settings.tenant.infisical.url, minio: settings.tenant.minio, registryPush: settings.tenant.registry.push, webTools: settings.tenant.webTools, memoryIndex: settings.tenant.memoryIndex });
  const plaintext = temporalTlsProblem(settings.temporal);
  if (plaintext) throw new Error(plaintext);
  connectTemporalAs(settings);
  keepPayloadsIn(settings.mongo);
  return { telemetry, dependencies };
}

export async function createEngineWorker(settings: EngineWorkerSettings, dependencies: DependencyStates, built?: Awaited<ReturnType<typeof buildActivities>>) {
  const activities = built ?? await buildActivities(settings, dependencies);
  const worker = await backendWorker(settings, { subject: 'koala-worker-engine', taskQueue: QUEUES.engine, activities });
  return { worker, activities };
}

async function main() {
  dotenv.config({ quiet: true });
  const settings = engineWorkerSettingsFrom(process.env);
  Runtime.install({
    logger,
    telemetryOptions: {
      metrics: {
        prometheus: {
          bindAddress: `${settings.listenHost}:${settings.temporalMetricsPort}`,
        },
      },
    },
  });
  const { telemetry, dependencies } = await engineWorkerSetup(settings);
  const { address } = settings.temporal;
  logger.info(`[EngineWorker] Starting — taskQueue=${QUEUES.engine}, address=${address}`);

  let activities: Awaited<ReturnType<typeof buildActivities>> | undefined;
  let current: Worker | undefined;
  if (settings.healthPort) serveHealth(settings.healthPort, settings.listenHost, () => current?.getState() === 'RUNNING');

  await keptRunning(async () => {
    const created = await createEngineWorker(settings, dependencies, activities);
    if (!activities) void dependencies.start();
    activities = created.activities;
    current = created.worker;
    logger.info('[EngineWorker] Connected, polling for work');
    return created.worker;
  }, { tag: '[EngineWorker]', logger, dependencies });
  await telemetry.shutdown().catch(ignore('the worker has stopped, and telemetry the collector did not take is dropped as it is whenever the collector is away'));
}

const startedAsProgram = process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (startedAsProgram) main().then(() => {
  logger.info('[EngineWorker] Stopped');
  process.exit(0);
}, (err) => {
  logger.error(err instanceof SettingsError ? `[EngineWorker] ${err.message}` : `[EngineWorker] fatal: ${(err as Error).message}`);
  process.exit(1);
});
