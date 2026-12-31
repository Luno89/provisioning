import { apiPath } from '@koala/engine-core/url-path'
import { api } from '../../../api/client'
import { talkKeys } from './talk'

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `DesignView`, which GET /api/projects/:id/designs answers, in apps/backend/src/projects/services/DesignService.ts,
 * and `PageShown` in apps/backend/src/projects/services/DesignBook.ts. `api/designs.integration.test.ts` holds each two equal.
 */
export interface DesignVersion {
  number: number
  by: string
  at: string
  pages: string[]
}

export interface DesignOption {
  id: string
  name: string
  versions: DesignVersion[]
}

export interface DesignChoice {
  optionId: string
  version: number
}

export interface ProjectDesign {
  id: string
  title: string
  conversationId: string
  room?: string
  roomTitle: string
  story?: { id: string; title: string; status: string }
  stands: 'waiting' | 'approved' | 'set-aside'
  options: DesignOption[]
  approval?: DesignChoice & { by: string; at: string; canTakeBack: boolean }
  createdAt: string
  updatedAt: string
}

export interface DesignPageShown {
  name: string
  html: string
}

export const designKeys = {
  all: () => [...talkKeys.all(), 'designs'] as const,
  of: (projectId: string) => [...designKeys.all(), projectId] as const,
  pages: (projectId: string, designId: string, { optionId, version }: DesignChoice) => ['design-pages', projectId, designId, optionId, version] as const,
}

export const getDesigns = (projectId: string): Promise<ProjectDesign[]> =>
  api.get<{ designs: ProjectDesign[] }>(apiPath`/projects/${projectId}/designs`).then((r) => r.data.designs)

export const getDesignPages = (projectId: string, designId: string, { optionId, version }: DesignChoice): Promise<DesignPageShown[]> =>
  api.get<{ pages: DesignPageShown[] }>(apiPath`/projects/${projectId}/designs/${designId}/pages`, { params: { option: optionId, version } }).then((r) => r.data.pages)

export interface PageChanged {
  page: number
  html: string
}

export const changeDesign = (projectId: string, designId: string, { optionId, version }: DesignChoice, pages: PageChanged[]): Promise<{ version: number }> =>
  api.post<{ version: number }>(apiPath`/projects/${projectId}/designs/${designId}/versions`, { option: optionId, version, pages }).then((r) => r.data)

export const approveDesign =(projectId: string, designId: string, { optionId, version }: DesignChoice): Promise<void> =>
  api.post(apiPath`/projects/${projectId}/designs/${designId}/approval`, { option: optionId, version }).then(() => undefined)

export const takeDesignBack = (projectId: string, designId: string): Promise<void> =>
  api.delete(apiPath`/projects/${projectId}/designs/${designId}/approval`).then(() => undefined)
