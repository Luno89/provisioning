import { api } from '../../../api/client'
import { apiPath } from '@koala/engine-core/url-path'
import type {
  ProviderStatus, GoogleDriveStatus, ValidationResult, BackupResult, DnsProviderInfo,
} from '../types/credentials'

export const credentialKeys = {
  all: ['credentials'] as const,
  list: () => [...credentialKeys.all, 'list'] as const,
  one: (provider: string) => [...credentialKeys.all, provider] as const,
  llm: () => [...credentialKeys.all, 'llm'] as const,
  dns: () => [...credentialKeys.all, 'dns-providers'] as const,
}

export const listDnsProviders = (): Promise<DnsProviderInfo[]> =>
  api.get<DnsProviderInfo[]>('/dns-providers').then((r) => r.data)

export const listProviders = (): Promise<ProviderStatus[]> =>
  api.get<{ providers: ProviderStatus[] }>('/credentials').then((r) => r.data.providers)

export const getCredentials = (provider: string): Promise<Record<string, string> | null> =>
  api.get<{ credentials: Record<string, string> | null }>(apiPath`/credentials/${provider}`)
    .then((r) => r.data.credentials)

export const saveCredentials = (provider: string, values: Record<string, string>): Promise<void> =>
  api.put(apiPath`/credentials/${provider}`, values).then(() => undefined)

export const deleteCredentials = (provider: string): Promise<void> =>
  api.delete(apiPath`/credentials/${provider}`).then(() => undefined)

export const validateCredentials = (
  provider: string,
  values: Record<string, string> = {},
): Promise<ValidationResult> =>
  api.post<ValidationResult>(apiPath`/credentials/validate/${provider}`, values).then((r) => r.data)

export const getDriveStatus = (): Promise<GoogleDriveStatus> =>
  api.get<{ credentials: GoogleDriveStatus | null }>('/credentials/googledrive')
    .then((r) => r.data.credentials ?? {})

export const driveConnectUrl = (): string => `${api.defaults.baseURL}/credentials/googledrive/connect`

export const openRouterConnectUrl = (): string => `${api.defaults.baseURL}/credentials/llm/openrouter/connect`

export const runBackup = (): Promise<BackupResult> =>
  api.post<BackupResult>('/backup/run').then((r) => r.data)

export const listLlmProviders = (): Promise<LlmProviderStatus[]> =>
  api.get<{ providers: LlmProviderStatus[] }>('/credentials/llm').then((r) => r.data.providers)

export const saveLlmCredentials = (data: {
  provider: string } & Partial<Record<LlmProviderFieldKey, string>>): Promise<{ endpoints: unknown[] }> =>
  api.post<{ endpoints: unknown[] }>('/credentials/llm', data).then((r) => r.data)

export const deleteLlmCredentials = (provider: string): Promise<{ removed: number }> =>
  api.delete<{ removed: number }>(apiPath`/credentials/llm/${provider}`).then((r) => r.data)

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `EndpointProvider` and `ProviderField` in apps/backend/src/models/lib/endpoint-providers.ts,
 * `ProviderStatus` in apps/backend/src/models/services/EndpointProviders.ts.
 */
export type LlmProviderFieldKey = 'apiKey' | 'baseUrl' | 'model' | 'machineId' | 'port'

export interface LlmProviderField {
  key: LlmProviderFieldKey; label: string; kind: 'secret' | 'text' | 'machine' | 'port'; placeholder: string; optional: boolean
}

interface LlmProviderDescription {
  provider: string; key: string; label: string; icon: string; color: string; docsUrl: string
  connectsWithAccount: boolean; fields: LlmProviderField[]; needs: string
  modelCount: number; hasKey: boolean
}

export type LlmProviderStatus =
  | LlmProviderDescription & { kind: 'hosted'; baseUrl: string; modelListAuth: boolean }
  | LlmProviderDescription & { kind: 'self-hosted'; defaultPort: number; keyName: string }
  | LlmProviderDescription & { kind: 'custom' }
