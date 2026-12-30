import type { AppSettings, DeploymentMetadata, RequestedAppSettings } from '../../platform/index.js';

type Field<K extends keyof DeploymentMetadata> = Exclude<DeploymentMetadata[K], undefined>;

export type DeployRequest = RequestedAppSettings & {
  id?: string;
  name?: string;
  namespace?: string;
  clusterId?: string;
  strategy?: Field<'strategy'>;
  appType?: string;
  storage?: Record<string, string>;
  webRepo?: string;
  webTag?: string;
  odooRepo?: string;
  odooTag?: string;
  dbRepo?: string;
  dbTag?: string;
  pgRepo?: string;
  pgTag?: string;
  url?: string;
  openWebuiTargetId?: string;
  hermesTargetId?: string;
  gitappProjectId?: string;
  gitappImageTag?: string;
};

type Kind = 'text' | 'number' | 'flag' | 'textRecord' | readonly string[];

const STRATEGIES = ['helm', 'native'] as const satisfies readonly Field<'strategy'>[];
const GPU_VENDORS = ['nvidia', 'amd'] as const satisfies readonly Field<'vllmGpuVendor'>[];
const DTYPES = ['auto', 'half', 'float16', 'bfloat16', 'float', 'float32'] as const satisfies readonly Field<'vllmDtype'>[];
const CACHE_MODES = ['FP16', 'Q8', 'Q6', 'Q4'] as const satisfies readonly Field<'tabbyCacheMode'>[];
const TOOL_FORMATS = ['mistral', 'mistral_old', 'qwen3_coder', 'gemma4', 'glm4_5', 'minimax_m2', 'harmony'] as const satisfies readonly Field<'tabbyToolFormat'>[];
const SEARCH_ENGINES = ['duckduckgo', 'tavily', 'brave', 'serper', 'bing'] as const satisfies readonly Field<'webuiWebSearchEngine'>[];
const RADIANCE_KV_DTYPES = ['bf16', 'i8'] as const satisfies readonly Field<'radianceKvCacheDtype'>[];
const IMMICH_GPUS = ['none', 'nvidia', 'amd'] as const satisfies readonly Field<'immichGpu'>[];

const REQUESTED_SETTINGS: { [K in keyof Required<RequestedAppSettings>]: Kind } = {
  vllmModel: 'text', vllmGpuCount: 'number', vllmGpuVendor: GPU_VENDORS, vllmCachePvc: 'text', vllmHfToken: 'text',
  vllmMaxModelLen: 'number', vllmGpuMemUtil: 'number', vllmExtraArgs: 'text', vllmToolCallingEnabled: 'flag',
  vllmToolCallParser: 'text', vllmServedModelName: 'text', vllmMaxNumSeqs: 'number', vllmDtype: DTYPES,
  vllmEnablePrefixCaching: 'flag',
  tabbyModel: 'text', tabbyRevision: 'text', tabbyGpuCount: 'number', tabbyHfToken: 'text', tabbyCachePvc: 'text',
  tabbyImageTag: 'text', tabbyCacheMode: CACHE_MODES, tabbyMaxSeqLen: 'number', tabbyMaxBatchSize: 'number',
  tabbyReasoning: 'flag', tabbyToolFormat: TOOL_FORMATS, tabbyInlineModelLoading: 'flag', tabbyDisableAuth: 'flag',
  tabbyMemoryLimit: 'text', tabbyShmSize: 'text', tabbyCpuLimit: 'text', tabbyExtraEnv: 'text',
  radianceModel: 'text', radianceFile: 'text', radianceGpuCount: 'number', radianceHfToken: 'text', radianceCachePvc: 'text', radianceMaxModelLen: 'number',
  radianceKvCacheDtype: RADIANCE_KV_DTYPES, radianceMaxNumSeqs: 'number',
  immichGpu: IMMICH_GPUS,
  searxngSecretKey: 'text', searxngEngines: 'text', crawl4aiApiToken: 'text', crawl4aiMemoryLimit: 'text', crawl4aiShmSize: 'text',
  gitappEnv: 'text', webuiEnableWebSearch: 'flag', webuiWebSearchEngine: SEARCH_ENGINES, webuiWebSearchApiKey: 'text', appSettings: 'textRecord',
};

export const APP_SETTINGS: { [K in keyof Required<AppSettings>]: Kind } = {
  ...REQUESTED_SETTINGS,
  nextcloudAdminPassword: 'text', nextcloudDbPassword: 'text', nextcloudDbRootPassword: 'text', odooDbPassword: 'text', odooAdminPassword: 'text', wordpressDbPassword: 'text', wordpressDbRootPassword: 'text', hermesDashboardPassword: 'text', radianceApiKey: 'text',
  verdaccioUpstream: 'text', verdaccioStorage: 'text',
};

const KINDS: { [K in keyof Required<DeployRequest>]: Kind } = {
  ...REQUESTED_SETTINGS,
  id: 'text', name: 'text', namespace: 'text', clusterId: 'text', strategy: STRATEGIES, appType: 'text',
  storage: 'textRecord',
  webRepo: 'text', webTag: 'text', odooRepo: 'text', odooTag: 'text', dbRepo: 'text', dbTag: 'text', pgRepo: 'text', pgTag: 'text', url: 'text',
  openWebuiTargetId: 'text', hermesTargetId: 'text', gitappProjectId: 'text', gitappImageTag: 'text',
};

function picked<T extends object>(keys: readonly (keyof T)[], from: T): T {
  const kept: Partial<T> = {};
  for (const key of keys) if (from[key] !== undefined) kept[key] = from[key];
  return kept as T;
}

export const appSettingsOf = (app: AppSettings): AppSettings => picked(Object.keys(APP_SETTINGS) as (keyof AppSettings)[], app);

export const requestedSettingsOf = (request: RequestedAppSettings): RequestedAppSettings => picked(Object.keys(REQUESTED_SETTINGS) as (keyof RequestedAppSettings)[], request);

export class DeployRequestProblem extends Error {
  readonly status = 400;
}

export type Defined<T> = { [K in keyof T]?: Exclude<T[K], undefined> };

export function definedFields<T extends object>(fields: T): Defined<T> {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as Defined<T>;
}

function valueOf(key: string, kind: Kind, value: unknown): unknown {
  if (value === undefined || value === null || value === '') return undefined;
  if (kind === 'text') {
    if (typeof value === 'string') return value;
    if (typeof value === 'number') return String(value);
  } else if (kind === 'number') {
    const n = typeof value === 'string' ? Number(value.trim()) : value;
    if (typeof n === 'number' && Number.isFinite(n)) return n;
  } else if (kind === 'flag') {
    if (typeof value === 'boolean') return value;
    if (value === 'true' || value === 'false') return value === 'true';
  } else if (kind === 'textRecord') {
    if (typeof value === 'object' && !Array.isArray(value) && Object.values(value).every((entry) => typeof entry === 'string')) return value;
  } else if (typeof value === 'string' && kind.includes(value)) {
    return value;
  }
  const wanted = typeof kind === 'string' ? { text: 'text', number: 'a number', flag: 'true or false', textRecord: 'names with text values' }[kind] : `one of ${kind.join(', ')}`;
  throw new DeployRequestProblem(`${key} should be ${wanted}, not ${JSON.stringify(value)}`);
}

const NOT_A_MODEL_SERVERS = ['odooRepo', 'odooTag', 'pgRepo', 'pgTag', 'dbRepo', 'dbTag'] as const;

const IMAGE_FIELDS = ['webRepo', 'webTag', ...NOT_A_MODEL_SERVERS] as const;

const PINNED_BUILD: Record<string, string> = { odoo: 'Odoo runs the build Koala pins, with its sign-in through Koala; Odoo with modules of your own is an Odoo project' };

const sentAny = (fields: Record<string, unknown>, keys: readonly string[]): string | undefined => keys.find((key) => fields[key] !== undefined && fields[key] !== null && fields[key] !== '');

export function pinnedBuildRefusal(appType: unknown, fields: Record<string, unknown>): string | undefined {
  const pinned = typeof appType === 'string' ? PINNED_BUILD[appType] : undefined;
  if (!pinned) return undefined;
  const sent = sentAny(fields, IMAGE_FIELDS);
  if (sent) return `${pinned}, so it takes no ${sent}`;
  if (fields.strategy === 'helm') return `${pinned}, which runs natively, never through a chart`;
  return undefined;
}

const SERVED_MODEL: Record<string, { field: keyof AppSettings; label: string; file?: keyof AppSettings; revision?: keyof AppSettings }> = { vllm: { field: 'vllmModel', label: 'vLLM' }, tabbyapi: { field: 'tabbyModel', label: 'TabbyAPI', revision: 'tabbyRevision' }, radiance: { field: 'radianceModel', label: 'Radiance', file: 'radianceFile' } };

function weightsNamedBy(appType: string, app: AppSettings): string | undefined {
  const served = SERVED_MODEL[appType];
  if (!served) return undefined;
  const named = (field: keyof AppSettings | undefined): string => {
    const value = field === undefined ? undefined : app[field];
    return typeof value === 'string' ? value.trim() : '';
  };
  const model = named(served.field);
  const variant = named(served.revision) || named(served.file);
  return model ? `${model}${variant ? ` (${variant})` : ''}` : undefined;
}

export function otherAppRefusal(has: Pick<DeploymentMetadata, 'name' | 'appType'> & AppSettings, asked: DeployRequest, machine: string): string | undefined {
  if (!has.appType || !asked.appType) return undefined;
  const another = 'give the new app another name. Nothing was deployed.';
  if (has.appType !== asked.appType) return `${has.name} on ${machine} is a ${has.appType} app, and this asks for ${asked.appType}: ${another}`;
  const wanted = weightsNamedBy(asked.appType, asked);
  const runs = weightsNamedBy(has.appType, has);
  if (wanted === undefined || wanted === runs) return undefined;
  return `${has.name} on ${machine} already runs ${runs ?? 'a model its record does not name'}, and this asks for ${wanted}: ${another}`;
}

export function unnamedModelRefusal(appType: unknown, fields: Record<string, unknown>): string | undefined {
  const served = typeof appType === 'string' ? SERVED_MODEL[appType] : undefined;
  if (!served) return undefined;
  const named = (field: string) => typeof fields[field] === 'string' && (fields[field] as string).trim() !== '';
  if (!named(served.field)) return `name the model ${served.label} serves: Koala deploys no model it was not told`;
  if (served.file && !named(served.file)) return `name the .rad file ${served.label} serves: Koala deploys no model it was not told`;
  return undefined;
}

export function deployRequestOf(fields: Record<string, unknown>): DeployRequest {
  if (fields.appType === 'vllm' || fields.appType === 'tabbyapi' || fields.appType === 'radiance') {
    const sent = sentAny(fields, NOT_A_MODEL_SERVERS);
    if (sent) throw new DeployRequestProblem(`a model server takes no ${sent}: its GPUs, vendor, Hugging Face token and image each have their own field`);
  }
  const pinned = pinnedBuildRefusal(fields.appType, fields);
  if (pinned) throw new DeployRequestProblem(pinned);
  if (sentAny(fields, ['modules']) && !(Array.isArray(fields.modules) && fields.modules.length === 0)) {
    throw new DeployRequestProblem('Koala builds no modules into an app\'s image, which no cluster it reaches could pull; release the modules through the project\'s repository instead');
  }
  const request: Record<string, unknown> = {};
  for (const [key, kind] of Object.entries(KINDS) as [keyof DeployRequest, Kind][]) {
    const value = valueOf(key, kind, fields[key]);
    if (value !== undefined) request[key] = value;
  }
  return request as DeployRequest;
}
