import { api } from '../../../api/client'
import { apiPath } from '@koala/engine-core/url-path'

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `Drift` in apps/backend/src/releases/services/CustomizationsService.ts, `InventoryItem` in apps/backend/src/releases/lib/release-compare.ts.
 */
export interface DriftItem {
  kind: string
  key: string
  name: string
}

export type Drift = { projectId: string; project: string } & (
  | { state: 'held'; module: string; items: DriftItem[] }
  | { state: 'nothing-live' | 'unreadable'; why: string }
)

export const customizationKeys = {
  drift: (projectId: string) => ['customizations', projectId] as const,
}

export const getDrift = (projectId: string): Promise<Drift> =>
  api.get<Drift>(apiPath`/projects/${projectId}/customizations`).then((r) => r.data)

export const proposeAdoption = (projectId: string, refs: string[], why: string): Promise<{ id: string }> =>
  api.post<{ id: string }>(apiPath`/projects/${projectId}/customizations/adopt`, { refs, why }).then((r) => r.data)
