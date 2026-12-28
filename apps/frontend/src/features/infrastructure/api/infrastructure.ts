import type { RevokedBecause, SignalView } from '../../engine'
import { api } from '../../../api/client'
import { apiPath } from '@koala/engine-core/url-path'
import type { HealthState, Overview } from '../../monitoring'
import type { RunningItem, RunningKind } from './running'

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: apps/backend/src/infrastructure/lib/cluster-workloads.ts (Workload and its parts),
 * apps/backend/src/infrastructure/lib/platform-services.ts (PlatformService, HelmReleaseJson),
 * apps/backend/src/infrastructure/lib/work-failures.ts (WorkFailure),
 * apps/backend/src/infrastructure/services/ClusterContentsService.ts (ClusterContents, ClusterNode, BrokenWorkload) and
 * apps/backend/src/infrastructure/services/InfrastructureViewService.ts (InfrastructureOverview) and
 * apps/backend/src/monitoring/services/MonitoringService.ts (KoalaView, with KoalaNumbers from apps/backend/src/monitoring/lib/monitoring-summary.ts).
 */
export type WorkloadState = 'ok' | 'starting' | 'warning' | 'down'
export type WorkloadKind = 'Deployment' | 'StatefulSet' | 'DaemonSet' | 'Job' | 'Pod'
export type WorkloadGroup = 'apps' | 'koala' | 'platform' | 'other'

export type WorkloadAbout =
  | { kind: 'app'; id: string; name: string; mine: boolean }
  | { kind: 'tree'; id: string; mine: boolean; check?: boolean }
  | { kind: 'run'; id: string; mine: boolean; check?: boolean }
  | { kind: 'project'; id: string; mine: boolean; check?: boolean }
  | { kind: 'builds' }
  | { kind: 'platform' }
  | { kind: 'other' }

export interface Workload {
  namespace: string
  kind: WorkloadKind
  name: string
  group: WorkloadGroup
  about: WorkloadAbout
  release?: string
  pods: { total: number; ready: number }
  state: WorkloadState
  reasons: string[]
  restarts: number
  memoryBytes?: number
  cpuCores?: number
  since?: string
}

export interface BrokenWorkload extends Workload {
  clusterId: string
  clusterName: string
}

export type ServiceKey = 'prometheus' | 'grafana' | 'alertmanager' | 'traefik' | 'gitea' | 'loki' | 'infisical'

export interface PlatformService {
  key: ServiceKey
  label: string
  does: string
  installed: boolean
  release?: { name: string; chart: string; version?: string; status: string }
  state: WorkloadState | 'absent'
  reasons: string[]
  pods: { total: number; ready: number }
  dashboard: boolean
  access: string
}

export interface HelmRelease {
  name: string
  namespace: string
  status: string
  chart: string
  app_version?: string
  updated?: string
}

export interface ClusterNode {
  name: string
  ready: boolean
  roles: string[]
  version?: string
  cpuCores?: number
  memoryBytes?: number
  gpus?: number
}

export interface ClusterContents {
  clusterId: string
  readAt: string
  reachable: boolean
  problem?: string
  can: 'see-everything'[]
  workloads: Workload[]
  finishedJobs: number
  measured: boolean
  services?: PlatformService[]
  releases?: HelmRelease[]
  releasesProblem?: string
  nodes?: ClusterNode[]
  nodesProblem?: string
}

export interface WorkFailure {
  id: string
  workflowId: string
  kind: RunningKind
  title: string
  opens: RunningItem['opens']
  reason: string
  failedAt: string
  handover?: string
}

export interface KoalaNumbers {
  reporting?: number
  requestsPerSecond?: number
  requestErrorShare?: number
  requestSeconds?: number
  modelCallsPerMinute?: number
  modelErrorShare?: number
  modelSeconds?: number
  modelQueued?: number
  workflowsStartedHour?: number
  activityFailuresHour?: number
  workFailuresDay?: number
}

export interface KoalaView {
  state: HealthState
  reasons: string[]
  numbers: KoalaNumbers
  services: string[]
  lines: string[]
  telemetry: { collector: boolean; tempo: boolean }
  checkedAt: string
}

export interface UnreadCluster {
  clusterId: string
  clusterName: string
  problem: string
}

export interface InfrastructureOverview {
  monitoring: Overview
  koala: KoalaView
  workloads: BrokenWorkload[]
  unreadClusters: UnreadCluster[]
  waiting: RunningItem[]
  running: number
  runningProblem?: string
  failures: WorkFailure[]
  dependencies: DependencyDown[]
  dependenciesUnread?: string
  egressBehind?: EgressBehind
  memoryKeepingDown?: MemoryKeepingDown
  signals: SignalView[]
  boundToWithdrawn: WithdrawnBinding[]
  appLogouts?: AppLogoutsView
}

/** ── DUPLICATED, KNOWINGLY ── `AppLogoutWaiting` in apps/backend/src/instances/lib/oidc.ts and `AppLogoutsView` in apps/backend/src/infrastructure/services/InfrastructureViewService.ts are the authority. */
export interface AppLogoutWaiting {
  app: string
  name: string
  email?: string
  why: RevokedBecause
  since: string
  attempts: number
  lastError: string
  lastTriedAt: string
}

export interface AppLogoutsView {
  waiting: AppLogoutWaiting[]
  unread?: string
}

/** ── DUPLICATED, KNOWINGLY ── `WithdrawnBinding` in apps/backend/src/infrastructure/lib/withdrawn-apps.ts is the authority. */
export interface WithdrawnBinding {
  projectId: string
  projectName: string
  appId: string
  appName: string
  reason: string
}

/** ── DUPLICATED, KNOWINGLY ── `KeepingState` in apps/backend/src/memory/services/memory-keeping.ts is the authority. */
export interface MemoryKeepingDown {
  since: string
  reason: string
}

/** ── DUPLICATED, KNOWINGLY ── `ProxyBehind` in apps/backend/src/infrastructure/services/EgressService.ts is the authority. */
export interface EgressBehind {
  since: string
  reason: string
  refused?: true
}

/**
 * ── DUPLICATED, KNOWINGLY ── `DependencyDown`, `DependencyId` and the process names in apps/backend/src/platform/lib/dependencies.ts
 * and apps/backend/src/platform/lib/settings.ts (KoalaProcess) are the authority.
 */
export type DependencyId = 'mongo' | 'temporal' | 'cluster' | 'minio' | 'gitea' | 'infisical' | 'registry' | 'huggingface' | 'searxng' | 'crawl4ai' | 'quickwit' | 'qdrant' | 'tei' | 'root' | 'collector' | 'twilio' | 'ovhcloud' | 'ovh-object-storage'

export type KoalaProcess = 'backend' | 'worker-host' | 'worker-cluster' | 'worker-engine'

export interface DependencyDown {
  dependency: DependencyId
  name: string
  since: string
  reason: string
  process: KoalaProcess
  where?: string
  refused?: true
}

export const infrastructureKeys = {
  all: () => ['infrastructure'] as const,
  overview: () => ['infrastructure', 'overview'] as const,
  cluster: (id: string) => ['infrastructure', 'cluster', id] as const,
  koala: () => ['infrastructure', 'koala'] as const,
}

export async function getInfrastructure(): Promise<InfrastructureOverview> {
  return (await api.get<InfrastructureOverview>('/infrastructure')).data
}

export async function getKoala(): Promise<KoalaView> {
  return (await api.get<KoalaView>('/monitoring/koala')).data
}

export async function getClusterContents(id: string): Promise<ClusterContents> {
  return (await api.get<ClusterContents>(apiPath`/infrastructure/clusters/${id}`)).data
}

export async function clearFailures(ids?: string[]): Promise<number> {
  return (await api.post<{ cleared: number }>('/infrastructure/failures/clear', ids ? { ids } : {})).data.cleared
}
