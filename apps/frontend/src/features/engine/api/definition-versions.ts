import { api } from '../../../api/client'
import { apiPath } from '@koala/engine-core/url-path'

export type DefinitionKind = 'procedure' | 'agent'

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `SavedBy` in apps/backend/src/engine/lib/definition-versions.ts.
 */
export type SavedBy =
  | { kind: 'person'; id: string }
  | { kind: 'agent'; agent: string; runId: string }
  | { kind: 'operation'; operation: string }
  | { kind: 'kept' }

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `VersionView` in apps/backend/src/engine/services/DefinitionVersions.ts.
 */
export interface VersionView {
  number: number
  name: string
  at: string
  by: SavedBy
  from?: string
  restores?: number
  changed: string[]
}

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `OpenedVersion` in apps/backend/src/engine/services/DefinitionVersions.ts.
 */
export interface OpenedVersion {
  name: string
  version?: VersionView
  contents: Record<string, unknown>
}

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `ComparedVersion` in apps/backend/src/engine/services/DefinitionVersions.ts.
 */
export interface ComparedVersion {
  number?: number
  name: string
  text: string
}

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `Comparison` in apps/backend/src/engine/services/DefinitionVersions.ts.
 */
export interface Comparison {
  before: ComparedVersion
  after: ComparedVersion
  changed: string[]
}

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `MovedOn` in apps/backend/src/engine/services/DefinitionVersions.ts.
 */
export interface MovedOn {
  error: string
  newest?: { number: number; name: string; mine: boolean }
  since: VersionView[]
}

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `DeletedDefinition` in apps/backend/src/engine/services/DefinitionVersions.ts.
 */
export interface DeletedDefinition {
  id: string
  last: number
  at: string
}

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `DEFINITION_SAVED` in apps/backend/src/engine/wiring/definition-changes.ts.
 */
export const DEFINITION_SAVED = 'definition-saved'

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `DefinitionSaved` in apps/backend/src/engine/wiring/definition-changes.ts.
 */
export interface DefinitionSaved {
  kind: DefinitionKind
  id: string
  number: number
}

export const versionKeys = {
  all: ['definition-versions'] as const,
  of: (kind: DefinitionKind, id: string) => ['definition-versions', kind, id] as const,
  one: (kind: DefinitionKind, id: string, which: string) => ['definition-versions', kind, id, 'one', which] as const,
  compared: (kind: DefinitionKind, id: string, before: string, after: string) => ['definition-versions', kind, id, 'compared', before, after] as const,
}

export const savedOver = (from: string | undefined): { params?: { from: string } } => (from === undefined ? {} : { params: { from } })

const versionsPath = (kind: DefinitionKind, id: string): string => (kind === 'agent' ? apiPath`/agents/${id}/versions` : apiPath`/procedures/${id}/versions`)

export async function listVersions(kind: DefinitionKind, id: string): Promise<VersionView[]> {
  const { data } = await api.get<{ versions: VersionView[] }>(versionsPath(kind, id))
  return data.versions
}

export async function openVersion(kind: DefinitionKind, id: string, which: string): Promise<OpenedVersion> {
  const { data } = await api.get<OpenedVersion>(`${versionsPath(kind, id)}${apiPath`/${which}`}`)
  return data
}

export async function compareVersions(kind: DefinitionKind, id: string, before: string, after: string): Promise<Comparison> {
  const { data } = await api.get<Comparison>(`${versionsPath(kind, id)}/compare`, { params: { before, after } })
  return data
}

export function movedOnIn(error: unknown): MovedOn | undefined {
  const response = (error as { response?: { status?: number; data?: MovedOn } } | undefined)?.response
  return response?.status === 409 ? response.data : undefined
}
