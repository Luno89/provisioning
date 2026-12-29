import { withWorkFor } from '@koala/engine-core/work-for'
import path from 'path';
import { isDeepStrictEqual } from 'node:util';
import { isCommitSha, type BuildPlan } from '../../releases/index.js'
import {
  cancelIfRunning, getTemporalClient, closedWith, thrownFor, failureOf, followThrough, type ClosedAs, type Watching, type SecretKey, type Database, type DependencyWaits,
  type ClusterMetadata, type DeploymentMetadata, type ProjectMetadata,
  type PipelineRunMetadata, type AppJobAction, type AskWaiting, type DependencyId, PLATFORM_OWNER, ownerIn, startedFor,
} from '../../platform/index.js'
import {
  looksLikeMcp, cachedProbes, mcpReachFrom, type McpProbe, type WaitingAsk,
} from '../../engine/index.js'
import type { DeploymentHealth } from '../store.js'
import { deployRequestFrom, missingNamespaceReason, namespacesByName, namespaceOf, removalHoldOf } from '../lib/app-namespace.js'
import { healthFromProbe } from '../lib/service-health.js'
import { FOLLOWED_DEPLOYMENT_STATUSES, FOLLOWED_RUN_STATUSES, followedAction, followedWhat, namesWorkflow, type FollowedAction, type FollowedRecord } from '../lib/followed-work.js'
import { tellDeploymentChanged } from './deployment-told.js'
import { WorkflowExecutionAlreadyStartedError } from '@temporalio/common'
import { isGrpcServiceError, WorkflowNotFoundError, type Client, type WorkflowExecutionInfo } from '@temporalio/client'
import type { temporal } from '@temporalio/proto'
import { ignore } from '@koala/engine-core/failures'
import { at, isOff, listAt, openPayloads, textAt, type MemoryIndexReach, type Off } from '../../platform/index.js'
import { DeployRequestProblem, deployRequestOf } from '../lib/deploy-request.js'
import { AdoptPlanWorkflow } from '../../workflows/AdoptPlanWorkflow.js'
import { DEFAULT_ENGINE_TASK_QUEUE, type GroveRunResult } from '../../engine-host/temporal/contracts.js'

export type GroveRunStatus =
  | { state: 'none' | 'unavailable' }
  | { state: 'running'; startedAt: string; turnId?: string | undefined; asking?: WaitingAsk[] | undefined }
  | { state: 'finished'; startedAt: string; closedAt?: string; result: GroveRunResult; turnId?: string | undefined }
  | { state: 'failed'; startedAt: string; closedAt?: string; reason: string; turnId?: string | undefined }
import { deploymentForProject, projectOfWork } from '../../projects/index.js'
import { keepEveryOwner, type ConsolidationReport } from '../../memory/index.js'
import { assessWorkload, partsWhy, reconciledStatus, withoutParts } from '@koala/provision'
import type { Reach } from '../lib/cluster-places.js'
import { isModelKind } from '../../models/index.js'
import type { ToolCallParsers } from '../../models/index.js'
import { ClusterService } from './ClusterService.js'
import { deployProjectBuild, planAppDeploy, startAppDeploy, startedDeployOf, type AppDeployDeps, type DeployPlan } from './AppDeploy.js'
import { AppJobs } from './AppJobs.js'
import { AppBusy, buildArgsOf, buildUnderway, jobUnderway, latestAttempt, pipelineRunIdOf, pipelineWorkflowIdOf, refusedWork, waitingOn } from '../lib/app-jobs.js'
import { executePipelineRunWorkflow } from '../../workflows/PipelineRunWorkflow.js'
import type { Server as SocketServer } from 'socket.io'
import { QUEUES } from '../../platform/index.js';

const GRPC_NOT_FOUND = 5

const CLUSTER_QUEUE = QUEUES.cluster
const RECONCILE_INTERVAL = 30000

const CONSOLIDATE_INTERVAL = 1_800_000

const DEEP_MERGE_FIELDS = ['storage', 'appSettings'] as const


export type WorkflowSummary = {
  workflowId: string
  runId: string
  type: string
  taskQueue: string
  status: string
  startTime: string
  closeTime: string | undefined
  historyLength: number
  owner: string | undefined
}

const summaryOf = (wf: Omit<WorkflowExecutionInfo, 'raw'>): WorkflowSummary => ({
  workflowId: wf.workflowId,
  runId: wf.runId,
  type: wf.type,
  taskQueue: wf.taskQueue,
  status: wf.status.name,
  startTime: wf.startTime.toISOString(),
  closeTime: wf.closeTime?.toISOString(),
  historyLength: wf.historyLength,
  owner: ownerIn(wf.typedSearchAttributes),
})

const attributesOf = (event: temporal.api.history.v1.IHistoryEvent): string | null => {
  const found = Object.entries(event).find(([key, value]) => key.endsWith('Attributes') && value)
  return found ? JSON.stringify(found[1]).slice(0, 500) : null
}

export interface WorkflowDeal {
  readonly id: string
  readonly event: string
  readonly waiting?: AskWaiting
  readonly failed?: string
}

export const BUILD_START = { workflow: executePipelineRunWorkflow, queue: CLUSTER_QUEUE }

const ASKS_WAIT_ON: readonly DependencyId[] = ['temporal', 'mongo', 'cluster']

type BuildStart = { started: string } | { waiting: AskWaiting } | { failed: string }

const REFUSED_UNTOUCHED = new Set(['VolumeCannotChange', 'DiskWouldBeLost', 'NextcloudBeforeRoot', 'ResizeAskedOfEarlierKoala'])

const EVENTS: Record<AppJobAction, string> = { 'app-deploy': 'app-deploy', 'app-resize': 'disk-resize', 'app-sync-config': 'config-sync', 'app-destroy': 'app-destroy' }

export interface ResourceDeal extends WorkflowDeal {
  readonly resourceId: string
}

export type TemporalReach =
  | { connected: true; serverVersion?: string }
  | { connected: false; reason: string }

export interface NothingToBuild {
  readonly event: 'nothing-to-build'
  readonly reason: string
}

export type TemporalConnect = (options?: { address?: string }) => Promise<Client>

async function getDefaultClient(address?: string, connect: TemporalConnect = getTemporalClient): Promise<Client> {
  return connect({ ...(address !== undefined ? { address } : {}) })
}

async function updatePipelineRunStatus(
  db: Database,
  runId: string,
  status: 'queued' | 'running' | 'succeeded' | 'failed',
  extra: { imageTag?: string; errorMessage?: string } = {},
): Promise<void> {
  const runs = await db.releases.getPipelineRuns();
  const existing = runs.find((r) => r.id === runId);
  if (!existing) return;
  const imageTag = extra.imageTag ?? existing.imageTag;
  const errorMessage = extra.errorMessage ?? existing.errorMessage;
  await db.releases.savePipelineRunInfo({
    ...existing,
    status,
    ...(imageTag !== undefined ? { imageTag } : {}),
    ...(errorMessage !== undefined ? { errorMessage } : {}),
    finishedAt: new Date().toISOString(),
  });
  if (status === 'succeeded' || status === 'failed') {
    const projects = await db.projects.getProjects();
    const project = projects.find((p) => p.id === existing.projectId);
    if (project) {
      await db.projects.saveProjectInfo({ ...project, lastBuildStatus: status });
    }
  }
}

type JobDecided = Pick<Partial<DeploymentMetadata>, 'asked' | 'healthReason' | 'serverStopped' | 'deployNotes' | 'resizeRefused' | 'storage'>

async function updateDeploymentStatus(
  db: Database,
  deploymentId: string,
  decided: JobDecided,
  status: DeploymentMetadata['status'],
  failure: string | undefined = undefined,
): Promise<void> {
  if (!(await db.infrastructure.getDeployments()).some((d) => d.id === deploymentId)) return
  await db.infrastructure.saveDeploymentInfo({ ...decided, id: deploymentId, status, ...(status === 'failed' && failure ? { failure } : {}) })
  await db.infrastructure.patchDeploymentHealth(deploymentId, { startup: undefined })
  if (status === 'failed') return
  const saved = (await db.infrastructure.getDeployments()).find((d) => d.id === deploymentId)
  if (saved?.failure === undefined) return
  const { failure: _cleared, ...rest } = saved
  await db.infrastructure.saveDeployment(rest)
}

async function forgetRefusedResize(db: Database, deploymentId: string): Promise<void> {
  const saved = (await db.infrastructure.getDeployments()).find((d) => d.id === deploymentId)
  if (saved?.resizeRefused === undefined) return
  const { resizeRefused: _grown, ...rest } = saved
  await db.infrastructure.saveDeployment(rest)
}

async function maybeSetDefaultModel(
  db: Database,
  deploymentId: string,
  ownerId: string | undefined,
  appType: string | undefined,
): Promise<void> {
  if (!ownerId || !isModelKind(appType)) return
  const user = await db.accounts.getUserById(ownerId)
  if (!user || user.defaultModelId) return
  await db.accounts.saveUser({ ...user, defaultModelId: deploymentId })
}

export const connectToTemporal = async (address: string, connect: TemporalConnect = getTemporalClient): Promise<Client> => {
  const c = await getDefaultClient(address, connect)
  return c
}

export class TemporalBridge {
  db!: Database
  private mcpProbeCache: ((dep: DeploymentMetadata) => Promise<McpProbe>) | undefined
  io: SocketServer | undefined
  client!: Client
  masterKey: SecretKey
  private readonly following = new Map<string, Promise<void>>()
  private readonly stopping = new AbortController()
  private watching: Watching[] = []
  private reached!: () => void
  private neverReached!: (why: Error) => void
  private readonly reaching = new Promise<void>((reached, never) => { this.reached = reached; this.neverReached = never })
  clusterService?: ClusterService
  readonly appJobs: AppJobs

  lastConsolidation?: ConsolidationReport

  constructor(
    db: Database,
    private readonly logDir: string,
    io?: SocketServer,
    masterKey?: SecretKey,
    clusterService?: ClusterService,
    private readonly seams: { connect?: TemporalConnect | undefined; dependencies?: DependencyWaits | undefined; toolCalling?: Pick<ToolCallParsers, 'decide' | 'pick'> | undefined; memoryIndex?: MemoryIndexReach | Off | undefined; rootUrl?: string | undefined } = {},
  ) {
    this.db = db
    this.io = io
    this.masterKey = masterKey || ''
    if (clusterService !== undefined) this.clusterService = clusterService
    this.appJobs = new AppJobs({
      db,
      client: () => this.client,
      handOver: (clusterId) => this.clusterAccess().handOver(clusterId),
      clusterById: (id) => this.getClusterById(id),
      logDir,
      told: (ownerId) => tellDeploymentChanged(this.io, ownerId),
      dependencies: seams.dependencies,
    })
    this.reaching.catch(ignore('a backend that stopped before it reached Temporal tells whoever waits on connected(), and nobody else'))
  }

  private clustersForConsolidation(): ClusterService {
    if (!this.clusterService) throw new Error('memories are consolidated through the cluster service, and this bridge was given none')
    return this.clusterService
  }

  private mcpProbes(dep: DeploymentMetadata): Promise<McpProbe> {
    this.mcpProbeCache ??= cachedProbes(mcpReachFrom({ access: this.clusterAccess(), clusterById: (id) => this.getClusterById(id) }).probe)
    return this.mcpProbeCache(dep)
  }

  private memoryIndex(): MemoryIndexReach {
    const index = this.seams.memoryIndex
    if (!index) throw new Error('memories are kept in the memory index, and this bridge was given none')
    if (isOff(index)) throw new Error(`memories cannot be kept here: ${index.off}`)
    return index
  }

  private toolCalling(): Pick<ToolCallParsers, 'decide' | 'pick'> {
    const toolCalling = this.seams.toolCalling
    if (!toolCalling) throw new Error('a vLLM app\'s tool calling is decided by the tool call parsers, and this bridge was given none')
    return toolCalling
  }

  private clusterAccess(): ClusterService['access'] {
    if (!this.clusterService) throw new Error('clusters are reached through the cluster service, and this bridge was given none')
    return this.clusterService.access
  }

  onBuilt?: (project: ProjectMetadata, run: PipelineRunMetadata) => Promise<boolean>
  onModelServed?: (ownerId: string) => void
  onAppApplied?: (deploymentId: string) => void
  onRemoveAppModel?: (dep: DeploymentMetadata) => Promise<{ removed: true } | { removed: false; kept: string } | { removed: false; error: string } | undefined>

  ensureSecrets?: (project: ProjectMetadata) => Promise<{ waiting: string[] }>
  decideRelease?: (project: ProjectMetadata, since: string, commit: string) => Promise<{ release: true } | { release: false; reason: string }>
  planBuild?: (project: ProjectMetadata, commitSha: string) => Promise<BuildPlan>

  isReady(): boolean {
    return !!this.client
  }

  connected(): Promise<void> {
    return this.reaching
  }

  async reach(): Promise<TemporalReach> {
    if (!this.client) return { connected: false, reason: 'the backend has not connected to Temporal yet' }
    try {
      const { serverVersion } = await this.client.workflowService.getSystemInfo({})
      return serverVersion ? { connected: true, serverVersion } : { connected: true }
    } catch (err) {
      return { connected: false, reason: (err as Error).message }
    }
  }

  private async getClusterById(id: string): Promise<ClusterMetadata | undefined> {
    if (this.clusterService?.isKoalasCluster(id)) return this.clusterService.ownCluster();
    const clusters = await this.db.infrastructure.getClusters();
    return clusters.find((c: ClusterMetadata) => c.id === id);
  }

  async start(address?: string): Promise<this> {
    const c = await getDefaultClient(address, this.seams.connect)
    this.client = c
    this.reached()
    return this
  }

  async stop(): Promise<void> {
    this.stopping.abort(new Error('the backend stops, so it follows no more work'))
    if (!this.client) this.neverReached(new Error('the backend stopped before it connected to Temporal, so nothing it was waiting to start will start'))
    await Promise.all(this.watching.splice(0).map((watching) => watching.close()))
    try {
      await this.client.connection.close()
    } catch (failure) {
      ignore('a connection to Temporal that is already closed has nothing left to close')(failure)
    }
  }

  private async resultOf<T>(wfId: string): Promise<T> {
    try {
      return await this.client.workflow.getHandle(wfId).result() as T
    } catch (err) {
      if (err instanceof WorkflowNotFoundError) throw err
      throw thrownFor(this.seams.dependencies, 'temporal', err)
    }
  }

  private async appliedOutcome(
    wfId: string,
  ): Promise<{ status: 'running' | 'unhealthy'; decided: JobDecided }> {
    const verdict = await this.resultOf<unknown>(wfId)
    const unhealthy = textAt(verdict, 'workload') === 'unhealthy'
    return {
      status: unhealthy ? 'unhealthy' : 'running',
      decided: { healthReason: textAt(verdict, 'workloadReason') ?? '', serverStopped: unhealthy && at(verdict, 'serverStopped') === true, ...(Array.isArray(at(verdict, 'notes')) ? { deployNotes: listAt(verdict, 'notes').filter((line): line is string => typeof line === 'string') } : {}) },
    }
  }

  follow(
    wfId: string,
    action: FollowedAction,
    resourceId: string,
    resourceName: string,
    meta?: DeploymentMetadata
  ): Promise<void> {
    if (!wfId) return Promise.resolve()
    const already = this.following.get(wfId)
    if (already) return already
    const following = followThrough(() => this.followUntilClosed(wfId, action, resourceId, resourceName, meta), {
      what: followedWhat(action, resourceName),
      waits: this.seams.dependencies,
      signal: this.stopping.signal,
      failed: (why) => this.failedRecording(wfId, action, resourceId, why),
      log: (line) => console.warn(`[TemporalBridge] ${wfId}: ${line}`),
    }).finally(() => this.following.delete(wfId))
    this.following.set(wfId, following)
    return following
  }

  private followRecord(followed: FollowedRecord): void {
    const action = followedAction(followed)
    const wfId = followed.record.temporalWorkflowId
    if (!action || !wfId) return
    if (followed.kind === 'deployment') tellDeploymentChanged(this.io, followed.record.ownerId)
    if (followed.kind === 'deployment') void this.follow(wfId, action, followed.record.id, followed.record.name, followed.record)
    else void this.follow(wfId, action, followed.record.id, followed.record.projectId)
  }

  private async followUntilClosed(
    wfId: string,
    action: FollowedAction,
    resourceId: string,
    resourceName: string,
    meta?: DeploymentMetadata
  ): Promise<void> {
    let closed: ClosedAs
    let why: string | undefined
    let whyType: string | undefined
    try {
      ({ as: closed, why, whyType } = await closedWith(this.client.workflow.getHandle(wfId), this.stopping.signal))
    } catch (err) {
      throw thrownFor(this.seams.dependencies, 'temporal', err)
    }
    if (closed === 'RUNNING') return this.followUntilClosed(wfId, action, resourceId, resourceName, meta)
    if (closed === 'NOT_FOUND') console.warn(`[TemporalBridge] ${action} ${wfId} of ${resourceId} is not in Temporal, so it is taken as failed`)
    await this.settle(wfId, action, resourceId, resourceName, meta, closed === 'COMPLETED' || closed === 'TERMINATED' || closed === 'CANCELLED' ? closed : 'FAILED', why, whyType)
  }

  private async failedRecording(wfId: string, action: FollowedAction, resourceId: string, why: string): Promise<void> {
    if (action === 'pipeline-run') {
      const run = (await this.db.releases.getPipelineRuns()).find((entry) => entry.id === resourceId)
      if (!run || run.temporalWorkflowId !== wfId || !namesWorkflow(run, FOLLOWED_RUN_STATUSES)) return
      await updatePipelineRunStatus(this.db, resourceId, 'failed', { errorMessage: why })
      if (this.io) this.io.emit('pipeline-run-updated')
      return
    }
    const current = (await this.db.infrastructure.getDeployments()).find((dep) => dep.id === resourceId)
    if (!current || current.temporalWorkflowId !== wfId || !namesWorkflow(current, FOLLOWED_DEPLOYMENT_STATUSES)) return
    await updateDeploymentStatus(this.db, resourceId, {}, 'failed', why)
    tellDeploymentChanged(this.io, current.ownerId)
  }

  private async settle(
    wfId: string,
    action: FollowedAction,
    resourceId: string,
    resourceName: string,
    meta: DeploymentMetadata | undefined,
    name: 'COMPLETED' | 'FAILED' | 'TERMINATED' | 'CANCELLED',
    why?: string,
    whyType?: string,
  ): Promise<void> {
    const failure = name === 'FAILED' ? (why ?? 'its workflow failed without saying why') : name === 'COMPLETED' ? undefined : `its workflow was ${name.toLowerCase()}`
    const deployment = (): DeploymentMetadata => {
      if (!meta) throw new Error(`${action} ${wfId} of ${resourceId} is followed without its deployment`)
      return meta
    }
    const ownerId = meta?.ownerId
    let pipelineImageTag: string | undefined
    if (name === 'COMPLETED' && action === 'pipeline-run') {
      pipelineImageTag = (await this.resultOf<Awaited<ReturnType<typeof executePipelineRunWorkflow>>>(wfId)).imageTag
    }

    if (action === 'app-deploy' || action === 'app-resize' || action === 'app-sync-config') {
      const statusBefore = meta?.followedFor?.statusBefore
      const refused = name === 'FAILED' && why && whyType && REFUSED_UNTOUCHED.has(whyType) && statusBefore && statusBefore !== 'deploying' ? { why, statusBefore } : undefined
      if (refused && action === 'app-resize') {
        await updateDeploymentStatus(this.db, resourceId, { resizeRefused: { asked: meta?.followedFor?.newStorage ?? {}, why: refused.why, at: new Date().toISOString() } }, refused.statusBefore)
        if (meta?.followedFor?.withSettings) await this.syncConfig(resourceId)
      } else if (refused) {
        await updateDeploymentStatus(this.db, resourceId, await this.appJobs.refusedUntouched(deployment(), action, refused.why), refused.statusBefore)
      } else if (name === 'COMPLETED') {
        const followed = deployment()
        const done = await this.appliedOutcome(wfId)
        const grown = action === 'app-resize' ? { storage: { ...followed.storage, ...followed.followedFor?.newStorage } } : {}
        await updateDeploymentStatus(this.db, resourceId, { ...done.decided, ...grown }, done.status)
        if (action === 'app-resize') await forgetRefusedResize(this.db, resourceId)
        this.onAppApplied?.(resourceId)
        if (action === 'app-deploy' && done.status === 'running') {
          await maybeSetDefaultModel(this.db, resourceId, followed.ownerId, followed.appType)
          if (followed.ownerId && isModelKind(followed.appType)) this.onModelServed?.(followed.ownerId)
        }
      } else {
        await updateDeploymentStatus(this.db, resourceId, {}, 'failed', failure)
      }
      tellDeploymentChanged(this.io, ownerId)
    } else if (action === 'app-destroy') {
      if (name === 'FAILED') {
        await updateDeploymentStatus(this.db, resourceId, {}, 'failed', failure)
      } else if (name === 'TERMINATED' || name === 'CANCELLED' || name === 'COMPLETED') {
        await this.db.infrastructure.deleteDeployment(resourceId)
        await this.db.accounts.forgetDefaultModels([resourceId])
        let modelDetail: { modelRemoved?: true; modelKept?: string; modelError?: string } = {}
        if (name === 'COMPLETED' && meta?.followedFor?.removeModel && this.onRemoveAppModel) {
          const outcome = await this.onRemoveAppModel(meta).catch((err: unknown) => ({ removed: false as const, error: (err as Error).message }))
          if (outcome?.removed) modelDetail = { modelRemoved: true }
          else if (outcome && 'kept' in outcome) modelDetail = { modelKept: outcome.kept }
          else if (outcome && 'error' in outcome) modelDetail = { modelError: outcome.error }
        }
        if (this.io && ownerId) this.io.to(`user:${ownerId}`).emit('resource-destroyed', { id: resourceId, type: 'deployment', name: resourceName, ...modelDetail })
      }
      tellDeploymentChanged(this.io, ownerId)
    } else if (action === 'pipeline-run') {
      if (name === 'FAILED' || name === 'TERMINATED' || name === 'CANCELLED') {
        await updatePipelineRunStatus(this.db, resourceId, 'failed', { errorMessage: `Workflow ${name}` })
      } else if (name === 'COMPLETED') {
        await updatePipelineRunStatus(this.db, resourceId, 'succeeded', pipelineImageTag !== undefined ? { imageTag: pipelineImageTag } : {})
        try {
          const [projects, runs] = await Promise.all([this.db.projects.getProjects(), this.db.releases.getPipelineRuns()])
          const run = runs.find((r) => r.id === resourceId)
          const project = run && projects.find((p) => p.id === run.projectId)
          const released = project && run && this.onBuilt ? await this.onBuilt(project, run) : false
          if (!released && project?.autoDeployOnBuild && run) {
            const since = deploymentForProject(project, await this.db.infrastructure.getDeployments())?.gitappImageTag?.split(':').pop()
            const decision = since && this.decideRelease ? await this.decideRelease(project, since, run.commitSha) : { release: true as const }
            if (decision.release) await this.promoteProjectBuild(project, run)
            else await this.db.releases.savePipelineRunInfo({ id: run.id, releaseSkipped: decision.reason })
          }
        } catch (err) {
          console.error(`[TemporalBridge] Auto-deploy-on-build failed for pipeline run ${resourceId}: ${(err as Error).message}`)
        }
      }
      if (this.io) this.io.emit('pipeline-run-updated')
    }
  }

  private forProject<T>(projectId: string | undefined, start: () => Promise<T>): Promise<T> {
    return withWorkFor({ project: projectId }, start)
  }

  async adoptPlan(ownerId: string, proposalId: string): Promise<string | undefined> {
    if (!this.client) return undefined
    const workflowId = `adopt-plan-${proposalId}`
    const proposal = await this.db.projects.getPlanProposal(ownerId, proposalId)
    const project = proposal ? await projectOfWork(this.db)(ownerId, { projectId: proposal.projectId, treeId: proposal.plan?.treeId, conversationId: proposal.conversationId }) : undefined
    const client = this.client
    await this.forProject(project, () => client.workflow.start(AdoptPlanWorkflow, {
      workflowId,
      taskQueue: DEFAULT_ENGINE_TASK_QUEUE,
      args: [{ ownerId, proposalId }],
      ...startedFor(ownerId),
      workflowIdReusePolicy: 'ALLOW_DUPLICATE',
    }))
    return workflowId
  }

  async startActiveWorkflowRecovery(): Promise<void> {
    this.client ??= await getDefaultClient(undefined, this.seams.connect)

    await this.followWork()
    this.startReconciliationLoop()
  }

  async followWork(): Promise<void> {
    if (this.watching.length > 0) return
    this.watching = [
      this.db.infrastructure.watchFollowed((followed) => this.followRecord(followed)),
      this.db.releases.watchLiveRuns((record) => this.followRecord({ kind: 'pipeline-run', record })),
    ]
    await Promise.all(this.watching.map((watching) => watching.ready))
    for (const record of await this.db.infrastructure.getDeployments()) this.followRecord({ kind: 'deployment', record })
    for (const record of await this.db.releases.getPipelineRuns()) this.followRecord({ kind: 'pipeline-run', record })
  }

  async checkApps(): Promise<void> {
    const deployments = await this.db.infrastructure.getDeployments()

    const access = this.clustersForConsolidation().access
    const reaches = new Map<string, Reach | undefined>()
    const reachOf = async (clusterId: string): Promise<Reach | undefined> => {
      if (reaches.has(clusterId)) return reaches.get(clusterId)
      let reach: Reach | undefined
      try {
        reach = await access.reach(clusterId)
      } catch (err) {
        console.warn(`[Reconcile] the apps on cluster ${clusterId} are not checked this pass, since it cannot be reached: ${(err as Error).message}`)
      }
      reaches.set(clusterId, reach)
      return reach
    }

    const namespaces = new Map<string, Map<string, unknown>>()
    const namespacesOn = async (reach: Reach): Promise<Map<string, unknown>> => {
      const known = namespaces.get(reach.clusterId)
      if (known) return known
      const found = namespacesByName(await access.kubectl(reach, ['get', 'namespaces', '-o', 'json']))
      namespaces.set(reach.clusterId, found)
      return found
    }
    const tell = async (dep: DeploymentMetadata, health: DeploymentHealth): Promise<void> => {
      await this.db.infrastructure.patchDeploymentHealth(dep.id, health)
      tellDeploymentChanged(this.io, dep.ownerId)
    }

    for (const dep of deployments) {
      if (dep.status !== 'running' && dep.status !== 'unhealthy' && dep.status !== 'destroying') continue
      try {
        const reach = await reachOf(dep.clusterId)
        if (!reach) continue
        const namespace = (await namespacesOn(reach)).get(namespaceOf(dep))
        if (dep.status === 'destroying') {
          const hold = namespace ? removalHoldOf(namespace) : undefined
          if ((hold ?? '') !== (dep.healthReason ?? '')) await tell(dep, { healthReason: hold })
          continue
        }
        if (!namespace) {
          const missing = missingNamespaceReason(namespaceOf(dep))
          if (dep.status !== 'unhealthy' || dep.healthReason !== missing) await tell(dep, { status: 'unhealthy', healthReason: missing })
          continue
        }
        const raw = await access.kubectl(reach, ['get', 'pods', '-n', namespaceOf(dep), '-o', 'json'])
        const pods = JSON.parse(raw) as unknown
        const { health, reason } = assessWorkload(withoutParts(pods))
        const partReason = health === 'healthy' ? partsWhy(pods) : ''

        let serviceReason = ''
        if (health === 'healthy' && looksLikeMcp(dep) && dep.ownerId) {
          try {
            const verdict = healthFromProbe(await this.mcpProbes(dep))
            if (verdict) serviceReason = verdict.reason
          } catch (err) {
            console.warn(`[Reconcile] ${dep.name}'s MCP server could not be asked how it is, so only its pods are judged: ${(err as Error).message}`)
          }
        }

        const effective = serviceReason ? 'unhealthy' as const : health
        const next = reconciledStatus(dep.status, effective)
        if (next) {
          console.warn(`[Reconcile] ${dep.name} is ${dep.status} but the workload is ${effective}${(serviceReason || reason) ? ` (${serviceReason || reason})` : ''} — marking ${next}`)
          await tell(dep, { status: next, healthReason: serviceReason || reason || partReason })
        } else if (dep.status === 'running' && effective === 'healthy' && partReason !== (dep.healthReason ?? '')) {
          await tell(dep, { healthReason: partReason })
        }
      } catch (err) {
        console.warn(`[Reconcile] ${dep.name} is not checked this pass: ${(err as Error).message}`)
      }
    }
  }

  private startReconciliationLoop(): void {
    const reconcile = async () => {
      if (!this.client) return
      try {
        await this.checkApps()
      } catch (err) {
        console.warn(`[Reconcile] Error: ${(err as Error).message}`)
      }

    }

    const consolidate = () => this.consolidateMemoryBank()

    for (const [pass, every] of [[reconcile, RECONCILE_INTERVAL], [consolidate, CONSOLIDATE_INTERVAL]] as const) {
      void pass()
      setInterval(() => { void pass() }, every)
    }
  }

  private consolidating = false

  async consolidateMemoryBank(): Promise<void> {
    if (this.consolidating) return
    this.consolidating = true
    try {
      const place = { db: this.db, index: () => this.memoryIndex() }
      for (const outcome of await keepEveryOwner(place)) {
        const { ownerId } = outcome.state
        if (!('report' in outcome)) {
          console.warn(`[Consolidate] ${ownerId}'s memories are not consolidated since ${outcome.state.since}: ${outcome.state.reason}`)
          continue
        }
        const { report } = outcome
        if (report.deduped || report.promoted) {
          console.log(`[Consolidate] ${ownerId}: ${report.live} live memories`
            + ` (deduped ${report.deduped}, promoted ${report.promoted},`
            + ` indexed ${report.indexed})`)
        }
        this.lastConsolidation = report
      }
    } catch (err) {
      console.warn(`[Consolidate] pass failed: ${(err as Error).message}`)
    } finally {
      this.consolidating = false
    }
  }

  async cancelIfRunning(wfId: string): Promise<boolean> {
    if (!this.client) return false
    return (await cancelIfRunning(this.client.workflow.getHandle(wfId))) !== 'not-running'
  }

  async cancelWorkflow(workflowId: string): Promise<'cancelled' | 'not-running' | 'unreachable'> {
    if (!this.isReady()) return 'unreachable';
    const handle = this.client.workflow.getHandle(workflowId);
    const status = await handle.describe().then((found) => found.status.name, (err: unknown) => {
      if (/not\s*found/i.test(String((err as Error)?.message ?? err))) return 'NOT_FOUND';
      throw err;
    });
    if (status !== 'RUNNING') return 'not-running';
    await handle.cancel();
    return 'cancelled';
  }

  async deployApp(config: Record<string, unknown>, userId?: string): Promise<ResourceDeal> {
    const asked = deployRequestFrom(config)
    if ('problem' in asked) throw new DeployRequestProblem(asked.problem)
    const { workflowId, deployment, waiting } = await startAppDeploy(this.appDeployDeps(), deployRequestOf(asked.request), userId)
    return { id: workflowId, resourceId: deployment.id, event: 'app-deploy', ...(waiting ? { waiting } : {}) }
  }

  async planDeploy(config: Record<string, unknown>, userId: string): Promise<DeployPlan> {
    const asked = deployRequestFrom(config)
    if ('problem' in asked) throw new DeployRequestProblem(asked.problem)
    return planAppDeploy(this.appDeployDeps(), deployRequestOf(asked.request), userId)
  }

  appDeployDeps(): AppDeployDeps {
    return {
      db: this.db,
      jobs: this.appJobs,
      masterKey: this.masterKey,
      clusterById: (id) => this.getClusterById(id),
      handOver: (clusterId) => this.clusterAccess().handOver(clusterId),
      toolCalling: {
        decide: async (app, asking) => this.toolCalling().decide(app, asking),
        pick: async (model, asking) => this.toolCalling().pick(model, asking),
      },
    }
  }

  async startAsked(): Promise<void> {
    await this.appJobs.startAsked()
    await this.startAskedBuilds()
  }

  startAskedWhenAnswering(states: { whenAnswering(dependency: DependencyId, heard: () => Promise<void> | void): void }): void {
    for (const dependency of ASKS_WAIT_ON) states.whenAnswering(dependency, () => this.startAsked().catch((err: Error) => console.warn(`[TemporalBridge] ${err.message}`)))
  }

  private async appJob(deploymentId: string, action: AppJobAction, given: { newStorage?: Record<string, string>; withSettings?: boolean; removeModel?: boolean; signInOnly?: boolean } = {}): Promise<WorkflowDeal> {
    const dep = (await this.db.infrastructure.getDeployments()).find((d: DeploymentMetadata) => d.id === deploymentId)
    if (!dep) throw new Error(`DeploymentMetadata not found (${action})`)
    const { workflowId, waiting } = startedDeployOf(await this.appJobs.ask(dep, action, given))
    return { id: workflowId, event: EVENTS[action], ...(waiting ? { waiting } : {}) }
  }

  async destroyApp(deploymentId: string, opts?: { removeModel?: boolean }): Promise<WorkflowDeal> {
    const found = (await this.db.infrastructure.getDeployments()).find((d: DeploymentMetadata) => d.id === deploymentId)
    if (!found) throw new Error('DeploymentMetadata not found (destroyApp)')
    if (found.asked) await this.appJobs.withdraw(found)
    else if (found.status === 'deploying' && found.temporalWorkflowId) await this.stopDeploy(found)
    if (found.asked?.action === 'app-deploy' && !found.temporalWorkflowId && found.asked.generation === 1) return { id: '', event: 'app-destroy' }
    return this.appJob(deploymentId, 'app-destroy', opts?.removeModel ? { removeModel: true } : {})
  }

  async askAgain(deploymentId: string): Promise<WorkflowDeal> {
    const dep = (await this.db.infrastructure.getDeployments()).find((d: DeploymentMetadata) => d.id === deploymentId)
    if (!dep?.asked?.refused) throw Object.assign(new Error(`${dep?.name ?? 'the app'} has nothing refused to ask again`), { status: 409 })
    return this.appJob(deploymentId, dep.asked.action, {
      ...(dep.asked.newStorage ? { newStorage: dep.asked.newStorage } : {}),
      ...(dep.asked.removeModel ? { removeModel: true } : {}),
      ...(dep.asked.signInOnly ? { signInOnly: true } : {}),
    })
  }

  async withdrawAsk(deploymentId: string): Promise<'withdrawn' | 'nothing-asked'> {
    const dep = (await this.db.infrastructure.getDeployments()).find((d: DeploymentMetadata) => d.id === deploymentId)
    return dep ? this.appJobs.withdraw(dep) : 'nothing-asked'
  }

  private async stopDeploy(dep: DeploymentMetadata): Promise<void> {
    const wfId = dep.temporalWorkflowId!
    await this.client!.workflow.getHandle(wfId).cancel().catch((err: unknown) => {
      if (!(err instanceof WorkflowNotFoundError)) throw err
    })
    this.followRecord({ kind: 'deployment', record: dep })
    await this.following.get(wfId)
  }

  async resizeDisk(deploymentId: string, storage: Record<string, string>): Promise<WorkflowDeal> {
    return this.updateConfigAndSync(deploymentId, { storage })
  }

  async syncConfig(deploymentId: string): Promise<WorkflowDeal> {
    return this.appJob(deploymentId, 'app-sync-config')
  }

  async syncSignIn(deploymentId: string): Promise<WorkflowDeal> {
    return this.appJob(deploymentId, 'app-sync-config', { signInOnly: true })
  }

  async updateConfigAndSync(deploymentId: string, patch: Partial<DeploymentMetadata>): Promise<WorkflowDeal> {
    const deployments = await this.db.infrastructure.getDeployments()
    const dep = deployments.find((d: DeploymentMetadata) => d.id === deploymentId)
    if (!dep) throw new Error('DeploymentMetadata not found (updateConfigAndSync)')
    const { storage: newStorage, ...settings } = patch
    const resizing = newStorage !== undefined && Object.keys(newStorage).length > 0
    const underway = jobUnderway(dep)
    if (underway && (resizing || dep.asked?.action !== 'app-sync-config')) throw new AppBusy(dep.name, underway)

    const merged: DeploymentMetadata = { ...dep, ...settings }
    for (const field of DEEP_MERGE_FIELDS) {
      const incoming = settings[field]
      if (incoming) {
        merged[field] = { ...(dep[field] ?? {}), ...incoming }
      }
    }
    await this.db.infrastructure.saveDeploymentInfo(merged)

    return resizing ? this.appJob(deploymentId, 'app-resize', { newStorage, withSettings: !isDeepStrictEqual(merged, dep) }) : this.syncConfig(deploymentId)
  }

  private reachable(): Client {
    if (!this.isReady()) throw Object.assign(new Error('Temporal is not reachable'), { status: 503 })
    return this.client
  }

  async listWorkflows(query?: string, pageSize?: number): Promise<WorkflowSummary[]> {
    const iter = this.reachable().workflow.list({ ...(query ? { query } : {}), pageSize: pageSize || 50 })
    const workflows: WorkflowSummary[] = []
    for await (const wf of iter) workflows.push(summaryOf(wf))
    return workflows
  }

  async countWorkflows(query?: string): Promise<number> {
    return (await this.reachable().workflow.count(query)).count
  }

  async describeWorkflow(workflowId: string): Promise<WorkflowSummary | null> {
    try {
      return summaryOf(await this.reachable().workflow.getHandle(workflowId).describe())
    } catch (err) {
      if (err instanceof WorkflowNotFoundError) return null
      throw err
    }
  }

  async startedWith(workflowId: string): Promise<unknown[] | undefined> {
    const client = this.reachable()
    try {
      const { history } = await client.workflowService.getWorkflowExecutionHistory({ namespace: client.options.namespace, execution: { workflowId }, maximumPageSize: 1 })
      return await openPayloads(client, history?.events?.[0]?.workflowExecutionStartedEventAttributes?.input?.payloads ?? [])
    } catch (err) {
      if (isGrpcServiceError(err) && err.code === GRPC_NOT_FOUND) return undefined
      throw err
    }
  }

  async getWorkflowHistory(workflowId: string): Promise<unknown[] | null> {
    try {
      const history = await this.reachable().workflow.getHandle(workflowId).fetchHistory()
      return (history.events ?? []).map((e) => ({
        id: e.eventId,
        type: e.eventType,
        time: e.eventTime,
        attributes: attributesOf(e),
      }))
    } catch (err) {
      if (err instanceof WorkflowNotFoundError || (isGrpcServiceError(err) && err.code === GRPC_NOT_FOUND)) return null
      throw err
    }
  }

  async runPipeline(project: ProjectMetadata, commitSha: string, ref: string): Promise<ResourceDeal | NothingToBuild> {
    if (!project.giteaOwner || !project.giteaRepo) {
      throw new Error(`Project ${project.id} has no repository to run a pipeline for.`)
    }
    if (!isCommitSha(commitSha)) throw new Error(`"${commitSha}" is not a commit to build`)
    const plan = this.planBuild ? await this.planBuild(project, commitSha) : undefined
    if (plan && !plan.build) {
      console.log(`[pipeline] ${project.name}: ${plan.reason}; no build recorded`)
      return { event: 'nothing-to-build', reason: plan.reason }
    }
    const latest = latestAttempt(await this.db.releases.getPipelineRuns(), project.id, commitSha)
    if (latest?.refused) return this.askBuildAgain(project, latest)
    if (latest && latest.status !== 'failed') return this.buildDeal(project, latest, latest.waiting ? { waiting: latest.waiting } : {})
    return this.nextAttempt(project, commitSha, ref, (latest?.attempt ?? 0) + 1)
  }

  private buildDeal(project: ProjectMetadata, run: PipelineRunMetadata, outcome: BuildStart | Record<string, never>): ResourceDeal {
    return {
      id: pipelineWorkflowIdOf(project.id, run.commitSha, run.attempt),
      resourceId: run.id,
      event: 'pipeline-run',
      ...('waiting' in outcome ? { waiting: outcome.waiting } : {}),
      ...('failed' in outcome ? { failed: outcome.failed } : {}),
    }
  }

  private async nextAttempt(project: ProjectMetadata, commitSha: string, ref: string, attempt: number): Promise<ResourceDeal> {
    const run: PipelineRunMetadata = {
      id: pipelineRunIdOf(project.id, commitSha, attempt),
      projectId: project.id,
      commitSha,
      ref,
      attempt,
      status: 'queued',
      logFile: path.join(this.logDir, `${Date.now()}-${Math.random().toString(36).slice(2)}-A1.log`),
      startedAt: new Date().toISOString(),
    }
    if (!(await this.db.releases.addPipelineRun(run))) {
      const taken = (await this.db.releases.getPipelineRuns()).find((one) => one.id === run.id) ?? run
      return this.buildDeal(project, taken, taken.waiting ? { waiting: taken.waiting } : {})
    }
    await this.db.projects.saveProjectInfo({ ...project, lastBuildStatus: 'queued' })
    if (this.io) this.io.emit('pipeline-run-updated')
    return this.buildDeal(project, run, await this.startBuild(project, run))
  }

  async askBuildAgain(project: ProjectMetadata, run: PipelineRunMetadata): Promise<ResourceDeal> {
    if (run.status === 'failed') {
      const latest = latestAttempt(await this.db.releases.getPipelineRuns(), project.id, run.commitSha)
      if (latest && latest.id !== run.id && latest.refused) return this.askBuildAgain(project, latest)
      if (latest && buildUnderway(latest)) return this.buildDeal(project, latest, latest.waiting ? { waiting: latest.waiting } : {})
      return this.nextAttempt(project, run.commitSha, run.ref, (latest?.attempt ?? 0) + 1)
    }
    if (!run.refused) throw Object.assign(new Error(`the build of ${run.commitSha.slice(0, 8)} was neither refused nor failed, so there is nothing to build again`), { status: 409 })
    const { refused: _refused, waiting: _waiting, ...asked } = run
    await this.db.releases.savePipelineRun(asked)
    return this.buildDeal(project, asked, await this.startBuild(project, asked))
  }

  async withdrawBuild(project: ProjectMetadata, run: PipelineRunMetadata): Promise<'withdrawn' | 'nothing-asked'> {
    const current = (await this.db.releases.getPipelineRuns()).find((one) => one.id === run.id && one.projectId === project.id)
    if (!current || current.temporalWorkflowId || current.status !== 'queued') return 'nothing-asked'
    await this.db.releases.deletePipelineRun(current.id)
    await this.stopBuild(pipelineWorkflowIdOf(project.id, current.commitSha, current.attempt))
    if (this.io) this.io.emit('pipeline-run-updated')
    return 'withdrawn'
  }

  private async stopBuild(workflowId: string): Promise<void> {
    if (!this.client) return
    await this.client.workflow.getHandle(workflowId).cancel().catch((err: unknown) => {
      if (!(err instanceof WorkflowNotFoundError)) throw err
    })
  }

  private async buildRefused(run: PipelineRunMetadata, project: ProjectMetadata, why: string, byTemporal?: string): Promise<BuildStart> {
    const at = new Date().toISOString()
    const { waiting: _waiting, ...kept } = run
    await this.db.releases.savePipelineRun({ ...kept, refused: { why, at } })
    if (byTemporal) await this.db.infrastructure.addWorkFailure(refusedWork(byTemporal, project.ownerId ?? PLATFORM_OWNER, `The build of ${project.name} at ${run.commitSha.slice(0, 8)} was refused by Temporal`, why, at))
    if (this.io) this.io.emit('pipeline-run-updated')
    return { failed: why }
  }

  private async buildFailed(run: PipelineRunMetadata, why: string): Promise<BuildStart> {
    await updatePipelineRunStatus(this.db, run.id, 'failed', { errorMessage: why })
    if (this.io) this.io.emit('pipeline-run-updated')
    return { failed: why }
  }

  private async startBuild(project: ProjectMetadata, run: PipelineRunMetadata): Promise<BuildStart> {
    if (!project.giteaOwner || !project.giteaRepo) return this.buildRefused(run, project, `the build could not be started: the project ${project.id} has no repository any more`)
    const wfId = pipelineWorkflowIdOf(project.id, run.commitSha, run.attempt)
    if (!run.logFile) return this.buildRefused(run, project, `the build could not be started: its run ${run.id} names no log file`)
    const args = buildArgsOf({ id: project.id, giteaOwner: project.giteaOwner, giteaRepo: project.giteaRepo }, { ...run, logFile: run.logFile })
    if (!this.client) return this.buildWaits(run, { dependency: 'temporal', name: 'Temporal', since: new Date().toISOString(), reason: 'this backend has not reached Temporal yet' })
    const client = this.client
    try {
      await this.forProject(project.id, () => client.workflow.start(BUILD_START.workflow, {
        workflowId: wfId,
        taskQueue: BUILD_START.queue,
        args: [args],
        ...startedFor(project.ownerId ?? PLATFORM_OWNER),
        workflowIdReusePolicy: 'REJECT_DUPLICATE',
        workflowIdConflictPolicy: 'USE_EXISTING',
      }))
    } catch (err) {
      if (!(err instanceof WorkflowExecutionAlreadyStartedError)) {
        const thrown = thrownFor(this.seams.dependencies, 'temporal', err)
        if (failureOf(thrown).kind === 'temporary') return this.buildWaits(run, waitingOn(thrown, new Date()))
        return this.buildRefused(run, project, `the build could not be started: ${(thrown as Error).message}`, wfId)
      }
    }
    const current = (await this.db.releases.getPipelineRuns()).find((one) => one.id === run.id)
    if (!current) {
      await this.stopBuild(wfId)
      return { failed: 'the build was withdrawn as it started, so it was stopped' }
    }
    if (current.temporalWorkflowId === wfId || current.status !== 'queued') return { started: wfId }
    const { waiting: _waiting, ...started } = current
    await this.db.releases.savePipelineRun({ ...started, temporalWorkflowId: wfId })
    if (this.io) this.io.emit('pipeline-run-updated')
    return { started: wfId }
  }

  private async buildWaits(run: PipelineRunMetadata, waiting: AskWaiting): Promise<BuildStart> {
    await this.db.releases.savePipelineRunInfo({ id: run.id, waiting })
    if (this.io) this.io.emit('pipeline-run-updated')
    return { waiting }
  }

  private async startAskedBuilds(): Promise<void> {
    if (!this.client) return
    const unstarted = (run: PipelineRunMetadata | undefined): run is PipelineRunMetadata => run?.status === 'queued' && !run.temporalWorkflowId && !run.refused
    const asked = (await this.db.releases.getPipelineRuns()).filter(unstarted).map((run) => run.id)
    for (const id of asked) {
      const run = (await this.db.releases.getPipelineRuns()).find((one) => one.id === id)
      if (!unstarted(run)) continue
      const project = (await this.db.projects.getProjects()).find((one) => one.id === run.projectId)
      if (project) await this.startBuild(project, run)
      else await this.buildFailed(run, 'the build could not be started: its project is gone')
    }
  }

  async promoteProjectBuild(project: ProjectMetadata, run: PipelineRunMetadata, userId?: string): Promise<ResourceDeal> {
    const secrets = await this.ensureSecrets?.(project)
    if (secrets?.waiting.length) throw new Error(`waiting for the person to enter ${secrets.waiting.join(', ')}`)
    const { workflowId, deployment } = await deployProjectBuild(this.appDeployDeps(), project, run, userId)
    return { id: workflowId, resourceId: deployment.id, event: 'app-deploy' }
  }
}
