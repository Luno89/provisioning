import { apiPath } from '@koala/engine-core/url-path'
import type { ProcedureDrawing } from '@koala/agent-engine/procedure'
import { api } from '../../../api/client'
import type { RunEnding } from '../../engine'

export type RunDrawing = ProcedureDrawing

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `WorkedBy` in apps/backend/src/projects/services/StoryReads.ts.
 */
export interface WorkedBy {
  kind?: string
  agent: { slug: string; name?: string }
  procedure?: { id: string; name: string }
}

export const storyReadKeys = {
  drawing: (turnId: string, runId: string) => ['run-drawing', turnId, runId] as const,
  workedBy: (treeId: string) => ['tree-worked-by', treeId] as const,
}

export const getRunDrawing = async (turnId: string, runId: string): Promise<RunDrawing> =>
  (await api.get<RunDrawing>(apiPath`/turns/${turnId}/runs/${runId}/procedure`)).data

export const listStoryEndings = async (turnId: string, runIds: readonly string[]): Promise<RunEnding[]> =>
  (await api.get<{ endings: RunEnding[] }>(apiPath`/turns/${turnId}/endings`, { params: { ids: runIds.join(',') } })).data.endings

export const getWorkedBy = async (treeId: string): Promise<WorkedBy> =>
  (await api.get<WorkedBy>(apiPath`/trees/${treeId}/worked-by`)).data
