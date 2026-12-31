import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, errorMessage } from '../../api/client'
import { useDebounce } from '../../shared/lib/use-debounce'
import { tabbyImageOptions, type TabbyImageTag } from './lib/tabby-image-tags'
import { nothingRead, unreadOf, type Unread } from '../../shared/lib/unread'

export interface HfModelSize {
  totalBytes: number
  fileCount: number
}

export interface ModelSearchResult {
  id: string
  downloads?: number
  likes?: number
  pipeline?: string
  lastModified?: string
}

/** ── DUPLICATED, KNOWINGLY ── `RadFile` in apps/backend/src/infrastructure/lib/huggingface.ts is the authority. */
export interface RadFile {
  file: string
  bytes: number
}

export const modelKeys = {
  radFiles: (repo: string) => ['rad-files', repo] as const,
  tags: (repo: string, query: TagQuery) => ['tags', repo, query] as const,
  localTags: (repo: string) => ['local-tags', repo] as const,
  hfSize: (params: Record<string, unknown>) => ['hf-size', params] as const,
  search: (appType: string, q: string) => ['model-search', appType, q] as const,
}

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `TagPage` and `TAG_SORTS` in apps/backend/src/infrastructure/lib/registry-tags.ts.
 */
export const TAG_SORTS = ['newest', 'oldest', 'version', 'name'] as const
export type TagSort = typeof TAG_SORTS[number]

export const TAG_SORT_LABELS: Record<TagSort, string> = {
  newest: 'Newest first',
  oldest: 'Oldest first',
  version: 'Version',
  name: 'Name (A–Z)',
}

export interface TagPage {
  tags: string[]
  page: number
  pageSize: number
  total: number
  totalPages: number
  sort: TagSort
}

export interface TagQuery {
  page?: number
  pageSize?: number
  sort?: TagSort
}

export const EMPTY_TAG_PAGE: TagPage = {
  tags: [], page: 1, pageSize: 30, total: 0, totalPages: 1, sort: 'newest',
}

export function useImageTags(repo: string, enabled: boolean, query: TagQuery = {}) {
  return useQuery({
    queryKey: modelKeys.tags(repo, query),
    queryFn: () => api.get<TagPage>('/registry/tags', {
      params: { repo, page: query.page, pageSize: query.pageSize, sort: query.sort },
    }).then((r) => r.data),
    enabled: enabled && !!repo,
    placeholderData: (prev) => prev,
  })
}

export function useLocalModelSearch(vendor: 'nvidia' | 'amd' | undefined, query: string, machineId: string | undefined) {
  const debounced = useDebounce(query, 400)
  return useQuery({
    queryKey: ['local-model-search', vendor, debounced, machineId ?? ''] as const,
    queryFn: () => api.get<LocalSearchResult>('/models/local-search', {
      params: { q: debounced, vendor, machineId },
    }).then((r) => r.data),
    enabled: vendor !== undefined && machineId !== undefined,
  })
}

/** ── DUPLICATED, KNOWINGLY ── `LocalSearchAnswer` and the types it names in apps/backend/src/models/lib/local-run.ts are the authority. */
export type LocalEngine = 'vllm' | 'tabbyapi' | 'radiance'

export interface LocalCandidate {
  repo: string
  revision?: string
  file?: string
  engine: LocalEngine
  format: 'safetensors' | 'exl3' | 'rad'
  downloads?: number
  likes?: number
  pipeline?: string
  onMachine?: boolean
  sizeBytes?: number
}

export interface UnnamedWeights {
  folder: string
  engine: LocalEngine
  sizeBytes: number
}

export interface UnsearchedEngine {
  engine: LocalEngine
  problem: string
}

export interface LocalSearchResult {
  candidates: LocalCandidate[]
  unnamed: UnnamedWeights[]
  machineUnread?: string
  unsearched: UnsearchedEngine[]
}

export function useHfModelSize(
  params: { repo: string; revision?: string },
  enabled: boolean,
) {
  return useQuery({
    queryKey: modelKeys.hfSize(params),
    queryFn: () => api.get<HfModelSize>('/models/hf-size', {
      params: { repo: params.repo, revision: params.revision || undefined },
    }).then((r) => r.data),
    enabled: enabled && !!params.repo,
  })
}

export function useModelSearch(appType: string, query: string, enabled: boolean) {
  const debounced = useDebounce(query, 400)
  return useQuery({
    queryKey: modelKeys.search(appType, debounced),
    queryFn: () => api.get<ModelSearchResult[]>('/models/search', {
      params: { q: debounced, appType },
    }).then((r) => r.data),
    enabled,
  })
}

export function useRadFiles(repo: string, enabled: boolean) {
  return useQuery({
    queryKey: modelKeys.radFiles(repo),
    queryFn: () => api.get<RadFile[]>('/models/rad-files', { params: { repo } }).then((r) => r.data),
    enabled: enabled && !!repo,
  })
}

export const TABBY_IMAGE_REPO = 'ghcr.io/theroyallab/tabbyapi';

export interface TabbyImageTagsRead {
  options: TabbyImageTag[]
  loading: boolean
  unread?: string | undefined
  stale?: Unread | undefined
  cachedUnread?: Unread | undefined
}

export function useTabbyImageTags(enabled: boolean): TabbyImageTagsRead {
  const tabbyQuery: TagQuery = { pageSize: 100 }
  const remote = useQuery({
    queryKey: modelKeys.tags(TABBY_IMAGE_REPO, tabbyQuery),
    queryFn: () => api.get<TagPage>('/registry/tags', {
      params: { repo: TABBY_IMAGE_REPO, pageSize: tabbyQuery.pageSize },
    }).then((r) => r.data.tags),
    enabled,
  })
  const local = useQuery({
    queryKey: modelKeys.localTags(TABBY_IMAGE_REPO),
    queryFn: () => api.get<string[]>('/registry/local-tags', { params: { repo: TABBY_IMAGE_REPO } }).then((r) => r.data),
    enabled,
  })

  const options = tabbyImageOptions(remote.data ?? [], local.data ?? [])
  const tagsUnread = unreadOf({ 'TabbyAPI image tags': remote })
  const cachedUnread = unreadOf({ 'TabbyAPI images on this machine': local })

  return {
    options,
    loading: remote.isLoading,
    unread: nothingRead(tagsUnread) ? errorMessage(tagsUnread.error) : undefined,
    stale: nothingRead(tagsUnread) ? undefined : tagsUnread,
    cachedUnread,
  }
}

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `ParserPick` in apps/backend/src/models/lib/tool-call-parsers.ts, answered by
 * apps/backend/src/models/routes/tool-call-parsers.ts.
 */
export type ToolCallParserSource = 'card' | 'template' | 'name'

export interface ToolCallParserChoice {
  parser: string
  label: string
}

export interface ToolCallParserScope {
  appType?: 'vllm' | 'tabbyapi' | 'radiance' | undefined
  vendor?: 'nvidia' | 'amd' | undefined
  image?: string | undefined
  webTag?: string | undefined
  tabbyImageTag?: string | undefined
  revision?: string | undefined
}

export type ToolCallParserPick =
  | {
      parser: string
      source: ToolCallParserSource
      sourceLabel: string
      image: string
      hfRevision: string
      checkedAt: string
      cached: boolean
      availableParsers: ToolCallParserChoice[]
    }
  | {
      source: 'ask'
      problem: string
      unsupportedFromCard?: string[]
      image: string
      hfRevision?: string
      checkedAt?: string
      cached?: boolean
      availableParsers: ToolCallParserChoice[]
    }
  | {
      source: 'not-needed'
      reason: string
      image: string
      checkedAt: string
      cached: boolean
      availableParsers: ToolCallParserChoice[]
    }

const scopeParamsOf = (scope?: ToolCallParserScope): Record<string, string> => {
  const params: Record<string, string> = {}
  if (scope?.appType) params.appType = scope.appType
  if (scope?.vendor) params.vendor = scope.vendor
  if (scope?.image) params.image = scope.image
  if (scope?.webTag) params.webTag = scope.webTag
  if (scope?.tabbyImageTag) params.tabbyImageTag = scope.tabbyImageTag
  return params
}

export const listToolCallParsers = (scope?: ToolCallParserScope): Promise<ToolCallParserChoice[]> =>
  api.get<ToolCallParserChoice[]>('/tool-call-parsers', { params: scopeParamsOf(scope) }).then((r) => r.data)

export const pickToolCallParser = (
  model: string,
  hfToken?: string,
  scope?: ToolCallParserScope,
  refresh?: boolean,
): Promise<ToolCallParserPick> =>
  api.post<ToolCallParserPick>(refresh ? '/tool-call-parsers/refresh' : '/tool-call-parsers/pick', {
    model,
    ...(hfToken ? { hfToken } : {}),
    ...(scope?.revision ? { revision: scope.revision } : {}),
    ...scopeParamsOf(scope),
    ...(refresh ? { refresh: true } : {}),
  }).then((r) => r.data)

export function useToolCallParsers(scope?: ToolCallParserScope) {
  return useQuery({
    queryKey: ['tool-call-parsers', scope?.appType ?? 'vllm', scope?.vendor ?? '', scope?.image ?? '', scope?.webTag ?? '', scope?.tabbyImageTag ?? ''] as const,
    queryFn: () => listToolCallParsers(scope),
    staleTime: 5 * 60_000,
  })
}

export function useToolCallParserPick(model: string, hfToken: string, enabled: boolean, scope?: ToolCallParserScope) {
  const typed = useDebounce(model.trim(), 400)
  const queryClient = useQueryClient()
  const queryKey = [
    'tool-call-parser-pick',
    typed,
    hfToken,
    scope?.appType ?? 'vllm',
    scope?.vendor ?? '',
    scope?.image ?? '',
    scope?.webTag ?? '',
    scope?.tabbyImageTag ?? '',
    scope?.revision ?? '',
  ] as const
  const query = useQuery({
    queryKey,
    queryFn: () => pickToolCallParser(typed, hfToken || undefined, scope, false),
    enabled: enabled && typed !== '' && typed === model.trim(),
    staleTime: 60_000,
  })
  const refresh = useMutation({
    mutationFn: () => pickToolCallParser(model.trim(), hfToken || undefined, scope, true),
    onSuccess: (fresh) => {
      queryClient.setQueryData(queryKey, fresh)
    },
  })
  return {
    ...query,
    data: refresh.data ?? query.data,
    error: refresh.error ?? query.error,
    lookAgain: () => {
      if (model.trim()) refresh.mutate()
    },
    refreshing: refresh.isPending,
  }
}

export function useHfBranches(repo: string, enabled: boolean) {
  return useQuery({
    queryKey: ['hf-branches', repo] as const,
    queryFn: () => api.get<string[]>('/models/hf-branches', { params: { repo } }).then((r) => r.data),
    enabled: enabled && !!repo,
    staleTime: 30_000,
  })
}

export interface ModelProvider {
  id: string
  name: string
  source: 'deployment' | 'endpoint'
  kind?: 'vllm' | 'tabbyapi' | 'radiance'
  sourceLabel?: string
  model: string
  baseUrl?: string
  isMesh?: boolean
  hasApiKey?: boolean
  gpuCount?: number
  clusterId?: string
  contextTokens?: number
  /**
   * ── DUPLICATED, KNOWINGLY ──
   * Authority: `ModelProvider.pricing` in apps/backend/src/models/lib/model-registry.ts, written from
   * `ModelEndpointMetadata.pricing`. Dollars per million tokens, as the gateway quoted them.
   */
  pricing?: { promptPerMTok: number; completionPerMTok: number }
  intelligence?: number
  /**
   * ── DUPLICATED, KNOWINGLY ──
   * Authority: `ModelProvider.chatProblem` in apps/backend/src/models/lib/model-registry.ts (`chatProblemOf`).
   * Why this model server cannot run a Koala chat; routing and the default refuse it.
   */
  chatProblem?: string
}

export const providerKeys = {
  list: () => ['models'] as const,
}

export const listModels = (): Promise<ModelProvider[]> =>
  api.get<ModelProvider[]>('/models').then((r) => r.data)

export const defaultModelKeys = {
  current: () => ['default-model'] as const,
}

export interface DefaultModelSetting {
  defaultModelId: string | null
  globalModelOverride: boolean
}

export const getDefaultModel = (): Promise<DefaultModelSetting> =>
  api.get<DefaultModelSetting>('/models/default').then((r) => r.data)

export const setGlobalModelOverride = (override: boolean): Promise<boolean> =>
  api.put<{ globalModelOverride: boolean }>('/models/default/override', { override })
    .then((r) => r.data.globalModelOverride)

export const setDefaultModel = (modelId: string | null): Promise<string | null> =>
  api.put<{ defaultModelId: string | null }>('/models/default', { modelId })
    .then((r) => r.data.defaultModelId)

export function useDefaultModel(enabled: boolean) {
  return useQuery({
    queryKey: defaultModelKeys.current(),
    queryFn: getDefaultModel,
    enabled,
  })
}

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `ModelRateLimitBucketSnapshot` in packages/agent-engine/src/model/model-rate-limiter.ts.
 */
export interface ModelTraffic {
  key: string
  label: string
  inFlight: number
  queued: number
  cooldownUntil?: string
  totalRequests: number
  total429: number
  totalErrors: number
  lastRequestAt?: string
  lastStatus?: number
}

export const MODEL_TRAFFIC_POLL_MS = 5_000

export async function getModelTraffic(): Promise<ModelTraffic[]> {
  return (await api.get<{ buckets: ModelTraffic[] }>('/models/rate-limits')).data.buckets
}

export const modelTrafficKeys = { all: () => ['model-traffic'] as const }

export function useModelTraffic() {
  return useQuery({ queryKey: modelTrafficKeys.all(), queryFn: getModelTraffic, refetchInterval: MODEL_TRAFFIC_POLL_MS })
}
