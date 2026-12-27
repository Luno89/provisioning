import { randomUUID } from 'node:crypto';
import { deploymentIdFor } from '../lib/deployment-id.js';
import { appJobId, jobUnderway } from '../lib/app-jobs.js';
import { AppJobRefused, type AppJobOutcome, type AppJobs } from './AppJobs.js';
import { newAppNamespace, sameOwner } from '../lib/app-namespace.js';
import { savedHuggingFaceToken } from './hugging-face-token.js';
import {
  type SecretKey, type Database, type ClusterMetadata, type DeploymentMetadata,
  type PipelineRunMetadata, type ProjectMetadata, type AskWaiting,
} from '../../platform/index.js';
import { CapacityError, checkCapacity } from '../lib/cluster-capacity.js';
import { gpuAskOf, gpuDeployRefusal } from '../lib/cluster-gpus.js';
import { immichMlOf } from '../lib/immich-ml.js';
import { contextFitOf, planContext } from './context-plan.js';
import type { ContextFit } from '../lib/context-fit.js';
import type { HandOver } from '../lib/cluster-places.js';
import { withSettingDefaults } from './app-job-args.js';
import { definedFields, DeployRequestProblem, otherAppRefusal, requestedSettingsOf, type DeployRequest } from '../lib/deploy-request.js';
import { withdrawnAppRefusal } from '../lib/withdrawn-apps.js';
import type { ParserPick, ToolCallParsers } from '../../models/index.js';

export interface AppDeployDeps {
  db: Database;
  jobs: Pick<AppJobs, 'ask'>;
  masterKey: SecretKey;
  clusterById: (id: string) => Promise<ClusterMetadata | undefined>;
  handOver: (clusterId: string) => Promise<HandOver>;
  toolCalling: Pick<ToolCallParsers, 'decide' | 'pick'>;
}

export interface StartedDeploy {
  workflowId: string;
  deployment: DeploymentMetadata;
  waiting?: AskWaiting | undefined;
}

export async function startAppDeploy(deps: AppDeployDeps, config: DeployRequest, userId?: string): Promise<StartedDeploy> {
    if (userId) {
      const cluster = (await deps.db.infrastructure.getClusters()).find((c: ClusterMetadata) => c.id === config.clusterId)
      const problem = config.appType && cluster ? checkCapacity(config.appType, cluster) : undefined
      if (problem) throw new CapacityError(problem)
    }

    const unresolved = await deps.db.infrastructure.getDeployments()
    let [dep] = unresolved.filter((d: DeploymentMetadata) => {
      if (config.name && d.name === config.name && d.clusterId === config.clusterId && sameOwner(d, userId)) return true
      if (config.id && d.id === config.id && sameOwner(d, userId)) return true
      return false
    })
    const withdrawn = withdrawnAppRefusal(dep?.appType ?? config.appType)
    if (withdrawn) throw new DeployRequestProblem(withdrawn)
    const newApp = !dep
    if (dep && dep.id !== config.id) {
      const other = otherAppRefusal(dep, config, (await deps.clusterById(dep.clusterId))?.name ?? dep.clusterId)
      if (other) throw new DeployRequestProblem(other)
    }
    const joined = dep && joinedDeployOf(dep, config)
    if (joined) return joined
    if (!dep) {
      if (!config.name || !config.clusterId) throw new DeployRequestProblem('a new app needs a name and a cluster to deploy to')
      if (!config.appType) throw new CapacityError('a new app needs its type: say which app to deploy')
      const target = await deps.clusterById(config.clusterId)
      const id = config.id || randomUUID()
      dep = {
        status: 'deploying',
        id,
        name: config.name,
        namespace: config.namespace || newAppNamespace(config.name, id),
        clusterId: target?.id ?? config.clusterId,
        strategy: config.strategy || 'helm',
        appType: config.appType,
        modules: config.modules || [],
        storage: config.storage || {},
        publicAccess: 'private',
        ...definedFields({
          webRepo: config.webRepo || config.odooRepo,
          webTag: config.webTag || config.odooTag,
          dbRepo: config.dbRepo || config.pgRepo,
          dbTag: config.dbTag || config.pgTag,
          url: config.url,
          ...requestedSettingsOf(config),
          vllmHfToken: config.vllmHfToken?.trim(),
          tabbyHfToken: config.tabbyHfToken?.trim(),
          radianceHfToken: config.radianceHfToken?.trim(),
          openWebuiTargetId: config.openWebuiTargetId,
          hermesTargetId: config.hermesTargetId,
        }),
        ...(userId !== undefined ? { ownerId: userId } : {}),
      }
      dep = withSettingDefaults(dep as DeploymentMetadata)
    }

    if (config.gitappProjectId) dep.gitappProjectId = config.gitappProjectId
    if (config.gitappImageTag) dep.gitappImageTag = config.gitappImageTag

    if (config.gitappImageTag) {
      const at = String(config.gitappImageTag).lastIndexOf(':')
      if (at > 0) {
        dep.webRepo = String(config.gitappImageTag).slice(0, at)
        dep.webTag = String(config.gitappImageTag).slice(at + 1)
      }
    } else {
      const repo = config.webRepo || config.odooRepo
      const tag = config.webTag || config.odooTag
      const placeholder = dep.appType !== 'odoo' && repo === 'library/odoo'
      if (repo && tag && !placeholder) {
        dep.webRepo = repo
        dep.webTag = tag
      }
    }
    if (config.gitappEnv) dep.gitappEnv = config.gitappEnv

    await giveSavedToken(deps, dep, userId, servesModel(dep.appType) || servesModel(config.appType))

  const targetCluster = await deps.clusterById(dep.clusterId)
  if (!dep.appType) throw new CapacityError(`${dep.name} has no app type recorded, so it cannot be deployed again: remove it and deploy it anew`)
  const gpus = gpuAskOf(dep.appType, dep as Record<string, unknown>)
  if (gpus && 'problem' in gpus) throw new CapacityError(gpus.problem)
  if (gpus) {
    if (!targetCluster) throw new CapacityError(`This app asks for GPUs, and the cluster ${dep.clusterId} is not known here.`)
    const decided = gpuDeployRefusal(targetCluster, gpus)
    if ('refused' in decided) throw new CapacityError(decided.refused)
    if (dep.appType === 'vllm') dep.vllmGpuVendor = decided.vendor
    dep.gpuResource = decided.resource
    await planContext(dep as DeploymentMetadata, targetCluster, decided.resource)
  }
  if (dep.appType === 'immich') {
    if (!targetCluster) throw new CapacityError(`Immich decides from its machine's report where its machine learning runs, and the cluster ${dep.clusterId} is not known here.`)
    const ml = immichMlOf(targetCluster)
    dep.immichMl = ml
    if (ml.resource) dep.gpuResource = ml.resource
    else delete dep.gpuResource
  }
  if (dep.appType === 'vllm') {
    const tools = await deps.toolCalling.decide(dep, { newApp, ownerId: userId ?? dep.ownerId })
    if ('problem' in tools) throw new DeployRequestProblem(tools.problem)
    Object.assign(dep, tools)
  }
  const handed = await deps.handOver(dep.clusterId)
  dep.deploymentId = deploymentIdFor(dep.deploymentId, dep.id || dep.name)
  const outcome = await deps.jobs.ask({ ...(dep as DeploymentMetadata), id: dep.id || dep.name }, 'app-deploy', { handed })
  return startedDeployOf(outcome)
}

const servesModel = (type: string | undefined) => type === 'vllm' || type === 'tabbyapi' || type === 'radiance'

async function giveSavedToken(deps: Pick<AppDeployDeps, 'db' | 'masterKey'>, dep: Partial<DeploymentMetadata>, userId: string | undefined, modelApp: boolean): Promise<void> {
  if (dep.vllmHfToken || dep.tabbyHfToken || dep.radianceHfToken || !userId || !modelApp) return
  const token = savedHuggingFaceToken((await deps.db.accounts.getUserById(userId))?.credentials, deps.masterKey)
  if (token && dep.appType === 'tabbyapi') dep.tabbyHfToken = token
  else if (token && dep.appType === 'radiance') dep.radianceHfToken = token
  else if (token) dep.vllmHfToken = token
}

export interface DeployPlan {
  context?: ContextFit | undefined
  toolParser?: ParserPick | undefined
}

async function planToolParserOf(
  deps: Pick<AppDeployDeps, 'toolCalling'>,
  dep: DeploymentMetadata,
  userId: string,
  vendor: 'nvidia' | 'amd',
): Promise<ParserPick | undefined> {
  if (dep.appType === 'vllm' && dep.vllmModel && dep.vllmToolCallingEnabled !== false) {
    return deps.toolCalling.pick(dep.vllmModel, {
      ownerId: userId,
      token: dep.vllmHfToken,
      appType: 'vllm',
      vendor,
      ...(dep.webTag ? { webTag: dep.webTag } : {}),
    })
  }
  if (dep.appType === 'tabbyapi' && dep.tabbyModel) {
    return deps.toolCalling.pick(dep.tabbyModel, {
      ownerId: userId,
      token: dep.tabbyHfToken,
      appType: 'tabbyapi',
      ...(dep.tabbyRevision ? { revision: dep.tabbyRevision } : {}),
      ...(dep.tabbyImageTag ? { tabbyImageTag: dep.tabbyImageTag } : {}),
    })
  }
  return undefined
}

export async function planAppDeploy(deps: Pick<AppDeployDeps, 'db' | 'masterKey' | 'clusterById' | 'toolCalling'>, config: DeployRequest, userId: string): Promise<DeployPlan> {
  if (!config.appType || !servesModel(config.appType)) return {}
  if (!config.clusterId) throw new DeployRequestProblem('a plan needs the cluster the app would deploy to')
  const cluster = await deps.clusterById(config.clusterId)
  if (!cluster) throw new CapacityError(`the cluster ${config.clusterId} is not known here`)
  const dep = withSettingDefaults({
    id: 'plan', name: config.name ?? config.appType, clusterId: cluster.id, strategy: 'native', status: 'deploying', appType: config.appType,
    ...definedFields({
      webTag: config.webTag || config.odooTag,
      ...requestedSettingsOf(config),
      vllmHfToken: config.vllmHfToken?.trim(),
      tabbyHfToken: config.tabbyHfToken?.trim(),
      radianceHfToken: config.radianceHfToken?.trim(),
    }),
  })
  await giveSavedToken(deps, dep, userId, true)
  const gpus = gpuAskOf(config.appType, dep as Record<string, unknown>)
  if (!gpus) return {}
  if ('problem' in gpus) return { context: { fits: false, reason: gpus.problem } }
  const decided = gpuDeployRefusal(cluster, gpus)
  if ('refused' in decided) return { context: { fits: false, reason: decided.refused } }
  const [context, toolParser] = await Promise.all([
    contextFitOf(dep, cluster, decided.resource),
    planToolParserOf(deps, dep, userId, decided.vendor),
  ])
  return {
    ...(context !== undefined ? { context } : {}),
    ...(toolParser !== undefined ? { toolParser } : {}),
  }
}

function joinedDeployOf(dep: DeploymentMetadata, config: DeployRequest): StartedDeploy | undefined {
  if (!config.gitappImageTag || dep.gitappImageTag !== config.gitappImageTag || dep.asked || !dep.temporalWorkflowId) return undefined
  const deployed = dep.status === 'running' || dep.status === 'unhealthy'
  return deployed || jobUnderway(dep) === 'app-deploy' ? { workflowId: dep.temporalWorkflowId, deployment: dep } : undefined
}

export function startedDeployOf(outcome: AppJobOutcome): StartedDeploy {
  if ('failed' in outcome) throw new AppJobRefused(outcome.failed)
  const workflowId = appJobId(outcome.deployment.id, outcome.deployment.asked?.generation ?? outcome.deployment.generation ?? 0)
  return 'waiting' in outcome
    ? { workflowId, deployment: outcome.deployment, waiting: outcome.waiting }
    : { workflowId: outcome.started, deployment: outcome.deployment }
}

export async function deployProjectBuild(deps: AppDeployDeps, project: ProjectMetadata, run: PipelineRunMetadata, userId?: string): Promise<StartedDeploy> {
  if (!run.imageTag) throw new Error('Pipeline run has no built image to promote');
  if (!project.targetClusterId) throw new Error('Project has no target cluster configured');
  const lastColon = run.imageTag.lastIndexOf(':');
  const started = await startAppDeploy(deps, {
    name: project.name,
    clusterId: project.targetClusterId,
    strategy: 'native',
    appType: 'gitapp',
    odooRepo: run.imageTag.slice(0, lastColon),
    odooTag: run.imageTag.slice(lastColon + 1),
    storage: {},
    gitappProjectId: project.id,
    gitappImageTag: run.imageTag,
    ...(project.deployEnv ? { gitappEnv: project.deployEnv } : {}),
  }, userId ?? project.ownerId);
  await deps.db.releases.savePipelineRunInfo({ id: run.id, promotedAt: new Date().toISOString(), deploymentId: started.deployment.id });
  return started;
}
