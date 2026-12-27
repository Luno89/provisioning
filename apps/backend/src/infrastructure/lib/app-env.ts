import { randomBytes } from 'node:crypto';
import type { AppSettings, DeploymentMetadata } from '../../platform/index.js';
import { appSettingsOf } from './deploy-request.js';
import type { SignInBundle } from './sign-in-spec.js';
import type { ImmichMlDevice } from 'cdktf-infra/immich-images';

export const FOLDED_SETTINGS = ['vllmHfToken', 'tabbyHfToken', 'tabbyImageTag', 'radianceHfToken'] as const satisfies readonly (keyof AppSettings)[];

export type EnvSettings = Omit<AppSettings, typeof FOLDED_SETTINGS[number]>;

export function envSettingsOf(app: AppSettings): EnvSettings {
  const settings: AppSettings = appSettingsOf(app);
  for (const folded of FOLDED_SETTINGS) delete settings[folded];
  return settings;
}

export interface AppEnvArgs extends EnvSettings {
  serviceType: string;
  physicalName: string;
  strategy: string;
  namespace: string;
  deploymentId: string;
  kubeconfigPath: string;
  appType: string;
  renderedSpec?: unknown;
  bindingsJson?: string | undefined;
  webRepo?: string | undefined;
  webTag?: string | undefined;
  dbRepo?: string | undefined;
  dbTag?: string | undefined;
  modelPreDownloaded?: boolean | undefined;
  modelImage?: string | undefined;
  gpuResource?: string | undefined;
  immichMlDevice?: ImmichMlDevice | undefined;
  hfToken?: string | undefined;
  tabbyModelSizeBytes?: number | undefined;
  openaiApiBaseUrl?: string | undefined;
  signInBundle?: SignInBundle | undefined;
  storageEnv: Record<string, string>;
}

export const TABBYAPI_DEFAULT_CACHE_MODE: 'FP16' | 'Q8' | 'Q6' | 'Q4' = 'Q8';
export const TABBYAPI_DEFAULT_REASONING = true;
export const TABBYAPI_DEFAULT_TOOL_FORMAT = 'qwen3_coder';
export const TABBYAPI_DEFAULT_INLINE_MODEL_LOADING = false;

export function resolveCrawl4aiDefaults(dep: DeploymentMetadata): DeploymentMetadata {
  if (dep.appType !== 'crawl4ai') return dep;
  return Object.assign({}, dep, {
    crawl4aiApiToken: dep.crawl4aiApiToken || randomBytes(32).toString('hex'),
  });
}

export function resolveSearxngDefaults(dep: DeploymentMetadata): DeploymentMetadata {
  if (dep.appType !== 'searxng') return dep;
  return Object.assign({}, dep, {
    searxngSecretKey: dep.searxngSecretKey || randomBytes(32).toString('hex'),
  });
}

export function resolveNextcloudDefaults(dep: DeploymentMetadata): DeploymentMetadata {
  if (dep.appType !== 'nextcloud') return dep;
  return Object.assign({}, dep, {
    nextcloudAdminPassword: dep.nextcloudAdminPassword || randomBytes(24).toString('hex'),
    nextcloudDbPassword: dep.nextcloudDbPassword || randomBytes(24).toString('hex'),
    nextcloudDbRootPassword: dep.nextcloudDbRootPassword || randomBytes(24).toString('hex'),
  });
}

export function resolveOdooDefaults(dep: DeploymentMetadata): DeploymentMetadata {
  if (dep.appType !== 'odoo') return dep;
  return Object.assign({}, dep, {
    odooDbPassword: dep.odooDbPassword || randomBytes(24).toString('hex'),
    odooAdminPassword: dep.odooAdminPassword || randomBytes(24).toString('hex'),
  });
}

export function resolveWordPressDefaults(dep: DeploymentMetadata): DeploymentMetadata {
  if (dep.appType !== 'wordpress' || dep.strategy !== 'native') return dep;
  return Object.assign({}, dep, {
    wordpressDbPassword: dep.wordpressDbPassword || randomBytes(24).toString('hex'),
    wordpressDbRootPassword: dep.wordpressDbRootPassword || randomBytes(24).toString('hex'),
  });
}

export function resolveHermesDefaults(dep: DeploymentMetadata): DeploymentMetadata {
  if (dep.appType !== 'hermes') return dep;
  return Object.assign({}, dep, {
    hermesDashboardPassword: dep.hermesDashboardPassword || randomBytes(24).toString('hex'),
  });
}

export function resolveTabbyDefaults(dep: DeploymentMetadata): DeploymentMetadata {
  if (dep.appType !== 'tabbyapi') return dep;
  return Object.assign({}, dep, {
    tabbyCacheMode: dep.tabbyCacheMode || TABBYAPI_DEFAULT_CACHE_MODE,
    tabbyReasoning: dep.tabbyReasoning !== undefined ? dep.tabbyReasoning : TABBYAPI_DEFAULT_REASONING,
    tabbyToolFormat: dep.tabbyToolFormat || TABBYAPI_DEFAULT_TOOL_FORMAT,
    tabbyInlineModelLoading: dep.tabbyInlineModelLoading !== undefined ? dep.tabbyInlineModelLoading : TABBYAPI_DEFAULT_INLINE_MODEL_LOADING,
  });
}

export const RADIANCE_DEFAULT_KV_CACHE_DTYPE = 'bf16';

export function resolveRadianceDefaults(dep: DeploymentMetadata): DeploymentMetadata {
  if (dep.appType !== 'radiance') return dep;
  return Object.assign({}, dep, {
    radianceKvCacheDtype: dep.radianceKvCacheDtype || RADIANCE_DEFAULT_KV_CACHE_DTYPE,
    radianceApiKey: dep.radianceApiKey || randomBytes(24).toString('hex'),
  });
}

export function modelHfToken(app: { appType?: string | undefined; vllmHfToken?: string | undefined; tabbyHfToken?: string | undefined; radianceHfToken?: string | undefined }): string | undefined {
  if (app.appType === 'vllm') return app.vllmHfToken;
  if (app.appType === 'tabbyapi') return app.tabbyHfToken;
  if (app.appType === 'radiance') return app.radianceHfToken;
  return undefined;
}

export function buildAppEnv(a: AppEnvArgs): Record<string, string> {
  return {
    STACK_TYPE: 'app',
    CLUSTER_NAME: a.physicalName,
    DEPLOYMENT_STRATEGY: a.strategy,
    DEPLOYMENT_NAME: a.namespace,
    DEPLOYMENT_ID: a.deploymentId,
    KUBECONFIG: a.kubeconfigPath,
    APP_SERVICE_TYPE: a.serviceType,
    APP_TYPE: a.appType,
    WEB_IMAGE_REPO: a.webRepo || '',
    WEB_IMAGE_TAG: a.webTag || '',
    DB_IMAGE_REPO: a.dbRepo || '',
    DB_IMAGE_TAG: a.dbTag || '',
    VPN_ENABLED: 'false',
    VPN_PROTOCOL: 'wireguard',
    VPN_CONFIG: '',
    VPN_DEDICATED_IP: '',
    ODOO_IMAGE_REPO: a.webRepo || '',
    ODOO_IMAGE_TAG: a.webTag || '',
    POSTGRES_IMAGE_REPO: a.dbRepo || '',
    POSTGRES_IMAGE_TAG: a.dbTag || '',
    VLLM_MODEL: a.vllmModel || '',
    ...(a.vllmGpuCount !== undefined ? { VLLM_GPU_COUNT: String(a.vllmGpuCount) } : {}),
    VLLM_GPU_VENDOR: a.vllmGpuVendor ?? '',
    VLLM_GPU_RESOURCE: a.gpuResource ?? '',
    VLLM_CACHE_PVC: a.vllmCachePvc || '',
    VLLM_MODEL_PREDOWNLOADED: a.modelPreDownloaded ? 'true' : 'false',
    MODEL_IMAGE: a.modelImage ?? '',
    HF_TOKEN: a.hfToken || '',
    VLLM_MAX_MODEL_LEN: a.vllmMaxModelLen !== undefined ? String(a.vllmMaxModelLen) : '',
    VLLM_GPU_MEM_UTIL: a.vllmGpuMemUtil !== undefined ? String(a.vllmGpuMemUtil) : '',
    VLLM_EXTRA_ARGS: a.vllmExtraArgs || '',
    VLLM_TOOL_CALLING_ENABLED: a.vllmToolCallingEnabled ? 'true' : 'false',
    VLLM_TOOL_CALL_PARSER: a.vllmToolCallParser || '',
    VLLM_SERVED_MODEL_NAME: a.vllmServedModelName || '',
    VLLM_MAX_NUM_SEQS: a.vllmMaxNumSeqs !== undefined ? String(a.vllmMaxNumSeqs) : '',
    VLLM_DTYPE: a.vllmDtype || '',
    VLLM_ENABLE_PREFIX_CACHING: a.vllmEnablePrefixCaching ? 'true' : 'false',
    TABBYAPI_MODEL: a.tabbyModel || '',
    TABBYAPI_REVISION: a.tabbyRevision || '',
    ...(a.tabbyGpuCount !== undefined ? { TABBYAPI_GPU_COUNT: String(a.tabbyGpuCount) } : {}),
    TABBYAPI_MODEL_SIZE_BYTES: a.tabbyModelSizeBytes !== undefined ? String(a.tabbyModelSizeBytes) : '',
    TABBYAPI_CACHE_PVC: a.tabbyCachePvc || '',
    TABBYAPI_CACHE_MODE: a.tabbyCacheMode || '',
    TABBYAPI_MAX_SEQ_LEN: a.tabbyMaxSeqLen !== undefined ? String(a.tabbyMaxSeqLen) : '',
    TABBYAPI_MAX_BATCH_SIZE: a.tabbyMaxBatchSize !== undefined ? String(a.tabbyMaxBatchSize) : '',
    TABBYAPI_REASONING: a.tabbyReasoning ? 'true' : 'false',
    TABBYAPI_TOOL_FORMAT: a.tabbyToolFormat || '',
    TABBYAPI_INLINE_MODEL_LOADING: a.tabbyInlineModelLoading ? 'true' : 'false',
    TABBYAPI_DISABLE_AUTH: a.tabbyDisableAuth === false ? 'false' : 'true',
    TABBYAPI_MEMORY_LIMIT: a.tabbyMemoryLimit || '',
    TABBYAPI_SHM_SIZE: a.tabbyShmSize || '',
    TABBYAPI_CPU_LIMIT: a.tabbyCpuLimit || '',
    TABBYAPI_EXTRA_ENV: a.tabbyExtraEnv || '',
    RADIANCE_MODEL: a.radianceModel || '',
    RADIANCE_FILE: a.radianceFile || '',
    ...(a.radianceGpuCount !== undefined ? { RADIANCE_GPU_COUNT: String(a.radianceGpuCount) } : {}),
    RADIANCE_GPU_RESOURCE: a.gpuResource ?? '',
    IMMICH_ML_DEVICE: a.immichMlDevice ?? '',
    IMMICH_ML_GPU_RESOURCE: a.gpuResource ?? '',
    RADIANCE_CACHE_PVC: a.radianceCachePvc || '',
    RADIANCE_MAX_MODEL_LEN: a.radianceMaxModelLen !== undefined ? String(a.radianceMaxModelLen) : '',
    RADIANCE_KV_CACHE_DTYPE: a.radianceKvCacheDtype || '',
    RADIANCE_MAX_NUM_SEQS: a.radianceMaxNumSeqs !== undefined ? String(a.radianceMaxNumSeqs) : '',
    RADIANCE_API_KEY: a.radianceApiKey || '',
    SEARXNG_SECRET_KEY: a.searxngSecretKey || '',
    SEARXNG_ENGINES: a.searxngEngines || '',
    CRAWL4AI_API_TOKEN: a.crawl4aiApiToken || '',
    CRAWL4AI_MEMORY_LIMIT: a.crawl4aiMemoryLimit || '',
    CRAWL4AI_SHM_SIZE: a.crawl4aiShmSize || '',
    NEXTCLOUD_ADMIN_PASSWORD: a.nextcloudAdminPassword || '',
    NEXTCLOUD_DB_PASSWORD: a.nextcloudDbPassword || '',
    NEXTCLOUD_DB_ROOT_PASSWORD: a.nextcloudDbRootPassword || '',
    ODOO_DB_PASSWORD: a.odooDbPassword || '',
    ODOO_ADMIN_PASSWORD: a.odooAdminPassword || '',
    WORDPRESS_DB_PASSWORD: a.wordpressDbPassword || '',
    WORDPRESS_DB_ROOT_PASSWORD: a.wordpressDbRootPassword || '',
    HERMES_DASHBOARD_PASSWORD: a.hermesDashboardPassword || '',
    VERDACCIO_UPSTREAM: a.verdaccioUpstream || '',
    VERDACCIO_STORAGE: a.verdaccioStorage || '',
    GITAPP_ENV: a.gitappEnv || '',
    OPENAI_API_BASE_URL: a.openaiApiBaseUrl || '',
    WEBUI_ENABLE_WEB_SEARCH: a.webuiEnableWebSearch === false ? 'false' : '',
    WEBUI_WEB_SEARCH_ENGINE: a.webuiWebSearchEngine || '',
    WEBUI_WEB_SEARCH_API_KEY: a.webuiWebSearchApiKey || '',
    APP_SETTINGS_JSON: JSON.stringify(a.appSettings ?? {}),
    APP_SPEC_JSON: a.renderedSpec ? JSON.stringify(a.renderedSpec) : '',
    BINDINGS_JSON: a.bindingsJson || '',
    APP_SIGN_IN_JSON: a.signInBundle ? JSON.stringify(a.signInBundle) : '',
    ...a.storageEnv,
  };
}
