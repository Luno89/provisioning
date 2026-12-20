import { skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../../../api/client'
import { unreadOf } from '../../../shared/lib/unread'
import { apiPath } from '@koala/engine-core/url-path'
import type { Deployment } from '../types/deployment'
import type { ClusterPod } from '../types/cluster'

export const deploymentKeys = {
  all: ['deployments'] as const,
  list: () => [...deploymentKeys.all, 'list'] as const,
  pods: (id?: string) => ['pods', id] as const,
  helm: (id?: string) => ['helm', id] as const,
  diagnostics: (id?: string) => ['diagnostics', id] as const,
  signIn: (id: string) => ['app-sign-in', id] as const,
  oauthClients: (id?: string) => ['app-oauth-clients', id] as const,
  modules: (appType?: string) => ['modules', appType] as const,
  resourcePlan: (id?: string) => ['resource-plan', id] as const,
  plan: (body: Record<string, unknown>) => ['deploy-plan', body] as const,
  logs: (type?: string, id?: string) => ['logs', type, id] as const,
  catalogue: () => [...deploymentKeys.all, 'catalogue'] as const,
}

export interface AppSignIn {
  describe: string
  login?: string
  password: string
}

export const getAppSignIn = (id: string): Promise<AppSignIn[]> =>
  api.get<{ signIns: AppSignIn[] }>(apiPath`/deployments/${id}/sign-in`).then((r) => r.data.signIns)

export const listDeployments = (): Promise<Deployment[]> =>
  api.get<Deployment[]>('/deployments').then((r) => r.data)

export interface AppImageDefaults {
  webRepo: string
  webTag: string
  dbRepo: string
  dbTag: string
}

export interface AppUiDefaults {
  helm?: AppImageDefaults
  native?: AppImageDefaults
  hasDatabase?: boolean
  strategies?: ('helm' | 'native')[]
  gpuOnly?: boolean
  toolFormats?: string[]
  pinned?: string
}

/** A catalogue entry — a stored AppSpec (built-in or a user's own), the one source koala and the deploy wizard both read from. */
export interface CatalogueEntry {
  id: string
  label?: string
  is?: string
  provides?: string[]
  /** True when this entry deploys via the generic renderApp() path and can skip the wizard's bespoke config steps; false for a construct-backed app (Odoo, WordPress, vLLM, ...) that still needs them. */
  deploysFromSpec?: boolean
  uiDefaults?: AppUiDefaults
}

export const listAppCatalogue = (): Promise<CatalogueEntry[]> =>
  api.get<CatalogueEntry[]>('/deployments/catalogue').then((r) => r.data)

export function useAppCatalogue() {
  return useQuery({ queryKey: deploymentKeys.catalogue(), queryFn: listAppCatalogue })
}

export interface PodsResponse {
  pods?: ClusterPod[]
  namespace?: string
}

export const getDeploymentPods = (id: string): Promise<PodsResponse> =>
  api.get<PodsResponse>(apiPath`/deployments/${id}/pods`).then((r) => r.data)

export const getHelmStatus = (id: string): Promise<{ content: string }> =>
  api.get<{ content: string }>(apiPath`/deployments/${id}/helm`).then((r) => r.data)

export const getDiagnostics = (id: string): Promise<{ content: string }> =>
  api.get<{ content: string }>(apiPath`/deployments/${id}/diagnostics`).then((r) => r.data)

export function useDeploymentPods(id: string | undefined, enabled: boolean) {
  const query = useQuery({
    queryKey: deploymentKeys.pods(id),
    queryFn: enabled && id ? () => getDeploymentPods(id) : skipToken,
    refetchInterval: 3000,
  })
  return {
    pods: query.data?.pods ?? [],
    namespace: query.data?.namespace,
    checkedAt: query.dataUpdatedAt,
    unread: unreadOf({ pods: query }),
  }
}

export function useHelmStatus(id: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: deploymentKeys.helm(id),
    queryFn: enabled && id ? () => getHelmStatus(id) : skipToken,
  })
}

export function useDiagnostics(id: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: deploymentKeys.diagnostics(id),
    queryFn: enabled && id ? () => getDiagnostics(id) : skipToken,
  })
}

export interface GitModule {
  id: string
  name?: string
  summary?: string
  author?: string
  version?: string
  description?: string
  repo?: string
}

export function useAvailableModules(appType: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: deploymentKeys.modules(appType),
    queryFn: () => api.get<GitModule[]>('/modules', { params: { appType: appType || 'odoo' } })
      .then((r) => r.data),
    enabled,
  })
}

export interface ResourcePlan {
  applicable: boolean
  memoryLimit?: string
  shmSize?: string
  cpuLimit?: string
  basis?: string
  refusal?: string
  unsized?: string
  unbudgeted?: string
}

export const getResourcePlan = (id: string): Promise<ResourcePlan> =>
  api.get<ResourcePlan>(apiPath`/deployments/${id}/resource-plan`).then((r) => r.data)

export function useResourcePlan(deployment: Deployment | null | undefined) {
  return useQuery({
    queryKey: deploymentKeys.resourcePlan(deployment?.id),
    queryFn: deployment && deployment.appType === 'tabbyapi' ? () => getResourcePlan(deployment.id) : skipToken,
    staleTime: 60_000,
  })
}

export interface LogTarget { type: 'cluster' | 'app'; id: string }

export const getInitialLogs = (target: LogTarget): Promise<{ content: string }> =>
  api.get<{ content: string }>(apiPath`/logs/${target.type}/${target.id}`).then((r) => r.data)

export function useInitialLogs(target: LogTarget | null, enabled: boolean) {
  return useQuery({
    queryKey: deploymentKeys.logs(target?.type, target?.id),
    queryFn: enabled && target ? () => getInitialLogs(target) : skipToken,
  })
}

export const deployApp = <T,>(body: unknown): Promise<T> =>
  api.post<T>('/deployments', body).then((r) => r.data)

/** ── DUPLICATED, KNOWINGLY ── `DeployPlan` in apps/backend/src/infrastructure/services/AppDeploy.ts and `ContextFit` in apps/backend/src/infrastructure/lib/context-fit.ts are the authority. */
export type ContextFit = { fits: true; maxContext: number; reason: string } | { fits: true; noContext: true; reason: string } | { fits: false; reason: string }

export interface DeployPlan {
  context?: ContextFit | undefined
}

export const planDeploy = (body: unknown): Promise<DeployPlan> =>
  api.post<DeployPlan>('/deployments/plan', body).then((r) => r.data)

export function useDeployPlan(body: Record<string, unknown>, enabled: boolean) {
  return useQuery({
    queryKey: deploymentKeys.plan(body),
    queryFn: () => planDeploy(body),
    enabled,
  })
}

export const destroyResource = (id: string, opts?: { removeModel?: boolean }): Promise<void> =>
  (opts?.removeModel
    ? api.delete(apiPath`/deployments/${id}`, { params: { removeModel: 'true' }, data: { removeModel: true } })
    : api.delete(apiPath`/deployments/${id}`)
  ).then(() => undefined)

export const withdrawAsk = (id: string): Promise<void> =>
  api.delete(apiPath`/deployments/${id}/ask`).then(() => undefined)

export const askAgain = (id: string): Promise<void> =>
  api.post(apiPath`/deployments/${id}/ask`).then(() => undefined)

export function useAskAgain() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => askAgain(id),
    onSettled: () => { void queryClient.invalidateQueries({ queryKey: deploymentKeys.all }) },
  })
}

export function useWithdrawAsk() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => withdrawAsk(id),
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: deploymentKeys.all }) },
  })
}

export type ExposureMode = 'public' | 'local'

export const exposeDeployment = (id: string, mode: ExposureMode): Promise<void> =>
  api.post(apiPath`/deployments/${id}/expose`, { mode }).then(() => undefined)

export const unexposeDeployment = (id: string, mode: ExposureMode): Promise<void> =>
  api.post(apiPath`/deployments/${id}/unexpose`, { mode }).then(() => undefined)

export const setDeploymentModules = (id: string, modules: string[]): Promise<void> =>
  api.patch(apiPath`/deployments/${id}/modules`, { modules }).then(() => undefined)

export const patchDeploymentConfig = (id: string, patch: Record<string, unknown>): Promise<void> =>
  api.patch(apiPath`/deployments/${id}/config`, patch).then(() => undefined)

export const setExposurePath = (id: string, path: string): Promise<void> =>
  api.patch(apiPath`/deployments/${id}/exposure-path`, { path }).then(() => undefined)

export type PublicAccess = 'private' | 'public'

export interface AppSsoDescriptor {
  mode: 'oidc' | 'edge-only' | 'app-own' | 'none'
  label: string
  description: string
  automatic: boolean
}

export interface AppOAuthClientView {
  clientId: string
  deploymentId: string
  kind: 'app-api' | 'app-sso'
  name: string
  resource: string
  createdAt: string
}

export interface AppOAuthClientsResponse {
  clients: AppOAuthClientView[]
  supported: boolean
  sso: AppSsoDescriptor
  issuer?: string
  tokenEndpoint?: string
  resource?: string
}

export interface CreatedAppOAuthClient extends AppOAuthClientView {
  clientSecret: string
  issuer: string
  tokenEndpoint: string
}

export const setPublicAccess = (id: string, access: PublicAccess): Promise<Deployment> =>
  api.put<Deployment>(apiPath`/deployments/${id}/public-access`, { access }).then((r) => r.data)

export const getAppOAuthClients = (id: string): Promise<AppOAuthClientsResponse> =>
  api.get<AppOAuthClientsResponse>(apiPath`/deployments/${id}/oauth-clients`).then((r) => r.data)

export function useAppOAuthClients(id: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: deploymentKeys.oauthClients(id),
    queryFn: enabled && id ? () => getAppOAuthClients(id) : skipToken,
  })
}

export const createAppOAuthClient = (id: string, name: string): Promise<CreatedAppOAuthClient> =>
  api.post<CreatedAppOAuthClient>(apiPath`/deployments/${id}/oauth-clients`, { name }).then((r) => r.data)

export const setSignInUpAgain = (id: string): Promise<Deployment> =>
  api.post<Deployment>(apiPath`/deployments/${id}/sign-in/again`).then((r) => r.data)

export const revokeAppOAuthClient = (id: string, clientId: string): Promise<void> =>
  api.delete(apiPath`/deployments/${id}/oauth-clients/${clientId}`).then(() => undefined)
