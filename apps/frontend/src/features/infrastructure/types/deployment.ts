import type { MachineWait } from '@koala/engine-core/koala-install'
export type AppListing = { checked: true; onCluster: boolean } | { checked: false; why: string }

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `AppJobAction`, `AppJobAsk`, `AskWaiting` and `AskRefused` in apps/backend/src/platform/lib/types.ts.
 */
export type AppJobAction = 'app-deploy' | 'app-resize' | 'app-sync-config' | 'app-destroy'

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `AppVolume` in apps/backend/src/infrastructure/lib/app-volumes.ts.
 */
export interface AppVolume {
  key: string
  size?: string
  growingTo?: string
}

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `ResizeRefused` in apps/backend/src/platform/lib/types.ts.
 */
export interface ResizeRefused {
  asked: Record<string, string>
  why: string
  at: string
}

export interface DependencyWait {
  dependency: string
  name: string
  since: string
  reason: string
}

export type { MachineWait }

export interface AskRefused {
  why: string
  at: string
}

export interface AppAsk {
  action: AppJobAction
  generation: number
  at: string
  waiting?: DependencyWait
  refused?: AskRefused
}

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `StartupPhase`, `DownloadShown` and `ModelStartup` in apps/backend/src/platform/lib/types.ts.
 */
export type StartupPhase = 'downloading' | 'loading-weights' | 'compiling' | 'warming-up' | 'ready'

export interface DownloadShown {
  done: number
  total: number
  file: string
  bytesPerSecond: number
  stalled: boolean
}

export interface LoadProgressShown {
  phase: 'preparing' | 'reading' | 'starting'
  readBytes?: number
  totalBytes?: number
}

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `ImmichMl` in apps/backend/src/platform/lib/types.ts.
 */
export interface ImmichMl {
  device: 'cpu' | 'cuda' | 'rocm'
  resource?: string
  says: string
}

export interface ModelStartup {
  phase: StartupPhase
  download?: DownloadShown
  load?: LoadProgressShown
}

export interface Deployment {
  id: string
  serverStopped?: boolean
  startup?: ModelStartup
  name: string
  appType: string
  clusterId: string
  status: string
  failure?: string
  resizeRefused?: ResizeRefused
  healthReason?: string
  deployNotes?: string[]
  immichMl?: ImmichMl
  listing?: AppListing
  strategy?: string
  modules?: string[]

  isExposed?: boolean
  exposureUrl?: string
  isExposedPublicly?: boolean
  publicAccess?: 'private' | 'public'
  publicExposureUrl?: string
  exposurePath?: string
  isExposedLocally?: boolean
  localExposureUrl?: string
  signInStatus?: 'running' | 'applied' | 'failed' | 'waiting'
  signInReason?: string
  signInAppliedAt?: string
  accountsUndone?: string
  url?: string

  webRepo?: string
  webTag?: string
  dbRepo?: string
  dbTag?: string

  lastLogPath?: string
  temporalWorkflowId?: string
  asked?: AppAsk
  waitsFor?: MachineWait
  can?: ('run')[]
  storage?: Record<string, unknown>
  volumes?: AppVolume[]

  vllmModel?: string
  tabbyModel?: string
  radianceModel?: string
  radianceFile?: string
  radiancePipeline?: string
  vpnEnabled?: boolean
  vpnProtocol?: string
  appSettings?: Record<string, string>

  [key: string]: unknown
}
