import type { Router } from 'express';
import type { DependencyId } from './dependencies.js';
import type { ProjectRole, ProjectShare } from './permissions.js';
import type { CacheOwner, GpuWithoutDriver, MachineGpu } from '@koala/engine-core';
import type { ClientPublicJwk } from '@koala/engine-core/root-client';
import { DNS_PROVIDER_NAMES, type DnsProviderName } from '../../infrastructure/lib/dns-providers.js';
import type { AgentUpdateReport, MachineAgent, ManualMachineAgent } from '../../machines/index.js';
export type Mounts = { use(path: string, router: Router): unknown };
export type PartialInfo<T> = { [K in keyof T]?: T[K] | undefined };

export interface ClusterMetadata {
  id: string;
  name: string;
  status: 'healthy' | 'stopped' | 'offline';
  lastLogPath?: string;
  temporalWorkflowId?: string;
  createdAt?: string;
  lastSyncedAt?: string;
  capacity?: {
    cpuCores: number;
    ramGb: number;
    gpuCount?: number;
    gpuVendor?: 'nvidia' | 'amd';
  };
  ownerId?: string;
  machineId?: string;
  kubeconfigEnc?: string;
  meshIp?: string;
  gpus?: MachineGpu[];
  gpuProblems?: string[];
  gpusWithoutDriver?: GpuWithoutDriver[];
  cacheOwner?: CacheOwner;
  [key: string]: unknown;
}

export interface RequestedAppSettings {
  vllmModel?: string;
  vllmGpuCount?: number;
  vllmGpuVendor?: 'nvidia' | 'amd';
  vllmCachePvc?: string;
  vllmHfToken?: string;
  vllmMaxModelLen?: number;
  vllmGpuMemUtil?: number;
  vllmExtraArgs?: string;
  vllmToolCallingEnabled?: boolean;
  vllmToolCallParser?: string;
  vllmServedModelName?: string;
  vllmMaxNumSeqs?: number;
  vllmDtype?: 'auto' | 'half' | 'float16' | 'bfloat16' | 'float' | 'float32';
  vllmEnablePrefixCaching?: boolean;
  tabbyModel?: string;
  tabbyRevision?: string;
  tabbyGpuCount?: number;
  tabbyHfToken?: string;
  tabbyCachePvc?: string;
  tabbyImageTag?: string;
  tabbyCacheMode?: 'FP16' | 'Q8' | 'Q6' | 'Q4';
  tabbyMaxSeqLen?: number;
  tabbyMaxBatchSize?: number;
  tabbyReasoning?: boolean;
  tabbyToolFormat?: 'mistral' | 'mistral_old' | 'qwen3_coder' | 'gemma4' | 'glm4_5' | 'minimax_m2' | 'harmony';
  tabbyInlineModelLoading?: boolean;
  tabbyDisableAuth?: boolean;
  tabbyMemoryLimit?: string;
  tabbyShmSize?: string;
  tabbyCpuLimit?: string;
  tabbyExtraEnv?: string;
  radianceModel?: string;
  radianceFile?: string;
  radianceGpuCount?: number;
  radianceHfToken?: string;
  radianceCachePvc?: string;
  radianceMaxModelLen?: number;
  radianceKvCacheDtype?: 'bf16' | 'i8';
  radianceMaxNumSeqs?: number;
  immichGpu?: 'none' | 'nvidia' | 'amd';
  searxngSecretKey?: string;
  searxngEngines?: string;
  crawl4aiApiToken?: string;
  crawl4aiMemoryLimit?: string;
  crawl4aiShmSize?: string;
  gitappEnv?: string;
  webuiEnableWebSearch?: boolean;
  webuiWebSearchEngine?: 'duckduckgo' | 'tavily' | 'brave' | 'serper' | 'bing';
  webuiWebSearchApiKey?: string;
  appSettings?: Record<string, string>;
}

export interface AppSettings extends RequestedAppSettings {
  nextcloudAdminPassword?: string;
  nextcloudDbPassword?: string;
  nextcloudDbRootPassword?: string;
  odooDbPassword?: string;
  odooAdminPassword?: string;
  wordpressDbPassword?: string;
  wordpressDbRootPassword?: string;
  hermesDashboardPassword?: string;
  radianceApiKey?: string;
  verdaccioUpstream?: string;
  verdaccioStorage?: string;
}

export type AppJobAction = 'app-deploy' | 'app-resize' | 'app-sync-config' | 'app-destroy';

export interface AskWaiting {
  dependency: DependencyId;
  name: string;
  since: string;
  reason: string;
}

export interface AppJobAsk {
  action: AppJobAction;
  generation: number;
  at: string;
  logPath: string;
  newStorage?: Record<string, string> | undefined;
  withSettings?: boolean | undefined;
  removeModel?: boolean | undefined;
  signInOnly?: boolean | undefined;
  waiting?: AskWaiting | undefined;
  refused?: AskRefused | undefined;
}

export interface AskRefused {
  why: string;
  at: string;
}

export type StartupPhase = 'downloading' | 'loading-weights' | 'compiling' | 'warming-up' | 'ready';

export interface DownloadShown {
  done: number;
  total: number;
  file: string;
  bytesPerSecond: number;
  stalled: boolean;
}

export interface LoadProgressShown {
  phase: 'preparing' | 'reading' | 'starting';
  readBytes?: number | undefined;
  totalBytes?: number | undefined;
}

export interface ModelStartup {
  phase: StartupPhase;
  download?: DownloadShown | undefined;
  load?: LoadProgressShown | undefined;
}

export interface ResizeRefused {
  asked: Record<string, string>;
  why: string;
  at: string;
}

export interface DeploymentMetadata extends AppSettings {
  id: string;
  minioRootUser?: string;
  minioRootPassword?: string;
  radiancePipeline?: string;
  startup?: ModelStartup | undefined;
  serverStopped?: boolean | undefined;
  failure?: string | undefined;
  resizeRefused?: ResizeRefused | undefined;
  name: string;
  deploymentId?: string;
  clusterId: string;
  ownerId?: string;
  strategy: 'helm' | 'native';
  appType?: string;
  gitappProjectId?: string;
  gitappImageTag?: string;
  gpuResource?: string;
  namespace?: string;
  status: 'deploying' | 'running' | 'failed' | 'unhealthy' | 'destroying' | 'discovered';
  goneFromCluster?: string;
  healthReason?: string;
  deployNotes?: string[];
  webRepo?: string;
  webTag?: string;
  dbRepo?: string;
  dbTag?: string;
  url?: string;
  isExposed?: boolean;
  exposureUrl?: string;
  exposurePath?: string;
  isExposedLocally?: boolean;
  localExposureUrl?: string;
  isExposedPublicly?: boolean;
  publicAccess?: 'private' | 'public';
  publicExposureUrl?: string;
  previewLocalUrl?: string;
  previewPublicUrl?: string;
  publicHostname?: string;
  ssoMode?: 'oidc' | 'account' | 'app-own' | 'edge-only';
  ssoClientId?: string;
  ssoClientSecret?: string;
  appAdminPassword?: string;
  appApiKey?: string;
  keepsOwnLogin?: boolean;
  signInStatus?: 'running' | 'applied' | 'failed' | 'waiting';
  signInReason?: string;
  signInAppliedAt?: string;
  accountsUndone?: string;
  lastLogPath?: string;
  modules?: string[];
  storage?: Record<string, string>;
  vpnEnabled?: boolean;
  vpnProtocol?: 'wireguard' | 'openvpn';
  vpnConfig?: string;
  vpnDedicatedIp?: string;
  temporalWorkflowId?: string;
  followedFor?: { workflowId: string; action: AppJobAction; newStorage?: Record<string, string> | undefined; withSettings?: boolean | undefined; removeModel?: boolean | undefined; statusBefore?: DeploymentMetadata['status'] | undefined } | undefined;
  generation?: number;
  asked?: AppJobAsk | undefined;
  lastSyncedAt?: string;
  llmApi?: { port: number; serviceSuffix?: string; apiPath?: string; model?: string };
  openWebuiTargetId?: string;
  hermesTargetId?: string;
  [key: string]: unknown;
}

export interface ModelEndpointMetadata {
  id: string;
  ownerId: string;
  name: string;
  baseUrl: string;
  provider?: string;
  model?: string;
  apiKeyEnc?: string;
  isMesh?: boolean;
  contextTokens?: number;
  pricing?: { promptPerMTok: number; completionPerMTok: number };
  intelligence?: number;
  createdAt: string;
  lastCheckedAt?: string;
  lastError?: string;
}

export type ProjectDeletionMode = 'archive' | 'permanent';

export interface ProjectRemoval {
  startedAt: string;
  requestedBy: string;
  mode: ProjectDeletionMode;
  phase: 'deleting' | 'archived';
  progress?: import('../../projects/index.js').DeletionProgress | undefined;
}

export type ProjectDeletionAsked = Omit<ProjectRemoval, 'phase' | 'progress'>;

export interface ProjectMetadata {
  id: string;
  name: string;
  giteaOwner?: string;
  giteaRepo?: string;
  ownerId?: string;
  targetClusterId?: string;
  language?: string;
  appType: string;
  autoDeployOnBuild?: boolean;  deployEnv?: string;
  needs?: { service: string; as?: string }[];
  webhookSecretEnc?: string;  lastBuildStatus?: 'queued' | 'running' | 'succeeded' | 'failed';
  requiredSecrets?: { key: string; source: string }[];
  infisicalReaderEnc?: string;
  removal?: ProjectRemoval | undefined;
  releaseName?: string | undefined;
  release?: import('../../releases/index.js').ReleaseHow | undefined;
  channelId?: string | undefined;
  roles: ProjectRole[];
  createdAt: string;
  executionTarget?: { kind: 'k8s' } | { kind: 'local-device'; deviceId: string; path?: string; egress?: LocalEgressRule[] };
  executionApproval?: 'plan' | 'auto';
  [key: string]: unknown;
}

export interface MeshRefusal {
  reason: string;
  at: string;
}

export interface LocalAgentDeviceMetadata {
  id: string;
  ownerId: string;
  name: string;
  joinedAt?: string | undefined;
  rootDir: string;
  meshIp?: string | undefined;
  meshRefusal?: MeshRefusal | undefined;
  createdAt: string;
  lastSeenAt?: string;
  os?: string | undefined;
  agents?: MachineAgent[] | undefined;
  agentsAt?: string | undefined;
  agentsNotSetUp?: string | undefined;
  agentsConfined?: true | undefined;
  agentsRefused?: string | undefined;
  agentsReach?: { hidden: string[]; writable: string[] } | undefined;
  hiddenFolders?: string[] | undefined;
  manualAgents?: ManualMachineAgent[] | undefined;
  agentSignIns?: Record<string, string> | undefined;
  agentBundle?: string | undefined;
  agentUpdate?: AgentUpdateReport | undefined;
  koalaWanted?: { name: string; at?: string | undefined; waiting?: AskWaiting | undefined } | undefined;
  koalaRefused?: { reason: string; at: string } | undefined;
  removal?: { startedAt: string } | undefined;
  offSince?: string | undefined;
  signIn?: { jwk: ClientPublicJwk; since: string } | undefined;
  previousSignIn?: { jwk: ClientPublicJwk; since: string } | undefined;
  metricsClient?: { secret: string; since: string } | undefined;
  previousMetricsClient?: { secret: string; since: string } | undefined;
  keyReplacement?: { reason: string; failedAt: string } | undefined;
  [key: string]: unknown;
}

export interface LocalEgressRule {
  host: string;
  ports?: number[];
}

export interface PendingApprovalMetadata {
  id: string;
  ownerId: string;
  leafId: string;
  projectId?: string;
  command: string;
  status: 'pending' | 'approved' | 'denied';
  createdAt: string;
  decidedAt?: string;
  [key: string]: unknown;
}

export interface PipelineRunMetadata {
  id: string;
  projectId: string;
  commitSha: string;
  ref: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  imageTag?: string;
  logFile?: string;
  temporalWorkflowId?: string;
  startedAt: string;
  finishedAt?: string;
  errorMessage?: string;
  commitMessage?: string;
  promotedAt?: string;
  deploymentId?: string;
  releaseRefused?: string;
  releaseSkipped?: string;
  releaseHeld?: string;
  attempt?: number | undefined;
  waiting?: AskWaiting | undefined;
  refused?: AskRefused | undefined;
  [key: string]: unknown;
}

export interface OvhCredentials {
  applicationKey: string;
  applicationSecret: string;
  consumerKey: string;
  subsidiary: string;
}

export interface HuggingFaceCredentials {
  hfToken: string;
  defaultModel?: string;
}

export interface ArtificialAnalysisCredentials {
  apiKey: string;
}

export interface GoogleDriveCredentials {
  refreshToken: string;
  backupPassword?: string;
  email?: string;
}

export type DnsCredentialRecords = { [K in DnsProviderName]?: Record<string, string> };

export interface CloudCredentials extends DnsCredentialRecords {
  ovh?: OvhCredentials;
  huggingface?: HuggingFaceCredentials;
  artificialanalysis?: ArtificialAnalysisCredentials;
  googledrive?: GoogleDriveCredentials;
}

export const CLOUD_PROVIDERS = [
  'ovh',
  ...DNS_PROVIDER_NAMES,
  'huggingface', 'artificialanalysis', 'googledrive',
] as const;

export type CloudProvider = typeof CLOUD_PROVIDERS[number];

export function isCloudProvider(value: unknown): value is CloudProvider {
  return typeof value === 'string' && (CLOUD_PROVIDERS as readonly string[]).includes(value);
}

export type PlatformGrant = 'operator';

export interface SignInLink {
  issuer: string;
  subject: string;
}

export interface UserMetadata {
  id: string;
  email: string;
  formerEmails?: string[] | undefined;
  everyEmailKept?: true | undefined;
  passwordHash?: string;
  signInLinks?: SignInLink[] | undefined;
  twoFactorEnabled: boolean;
  twoFactorSecret?: string;
  twoFactorPhone?: string;
  twoFactorPreferredMethod?: 'email' | 'sms';
  emailVerified: boolean;
  createdAt: string;
  credentials?: CloudCredentials;
  roles?: PlatformGrant[] | undefined;
  inviteAccounts?: number | undefined;
  extractionModelId?: string;
  defaultModelId?: string;
  globalModelOverride?: boolean;
  removal?: { startedAt: string; requestedBy: string } | undefined;
  space?: {
    person: string;
    checkRunId: string;
    scenarioId: string;
    models?: 'borrowed' | 'scripted' | undefined;
    script?: import('../../checks/index.js').CheckScript | undefined;
    world?: Record<string, unknown> | undefined;
  } | undefined;
}

export interface InviteMetadata {
  id: string;
  code?: string | undefined;
  codeHash?: string | undefined;
  expiresAt?: string | undefined;
  createdBy: string;
  createdAt: string;
  usedBy?: string;
  usedAt?: string;
  email?: string | undefined;
  project?: CollaboratorInvite | HubProjectInvite | undefined;
  app?: AppInvite | undefined;
  makesAccount?: boolean | undefined;
  withdrawnAt?: string | undefined;
}

export interface CollaboratorInvite {
  instanceId: string;
  projectId: string;
  name: string;
  role: 'collaborator';
}

export interface HubProjectInvite {
  name: string;
  role: string;
  join: string;
}

export interface AppInvite {
  instanceId: string;
  app: string;
  name: string;
  as: string;
}

export interface SharedThing {
  kind: 'project' | 'app';
  id: string;
}

export interface ShareKey {
  instanceId: string;
  to: SharedThing;
  personId: string;
}

export interface Share extends ShareKey, ProjectShare {
  id: string;
  to: SharedThing & { name: string };
  ownerId: string;
  email: string;
  joinedAt: string;
}
