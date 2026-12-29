import { apiPath } from '@koala/engine-core/url-path'
import { api } from '../../../api/client'

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `Talk`, which GET /api/talk answers, `KeptFromTalk` and `FoundInTalk`, in apps/backend/src/projects/lib/talk.ts,
 * and `READ_CHANGED` and `KEPT_CHANGED` in apps/backend/src/engine-host/temporal/stream-worker.ts.
 * `api/talk.integration.test.ts` holds each two equal.
 */
export interface LastSaid {
  by?: string
  said: string
  at: string
}

export interface TalkRoom {
  conversationId: string
  room: string
  title: string
  unread: number
  named: number
  last?: LastSaid
}

export interface TalkProject {
  id: string
  name: string
  unread: number
  named: number
  last?: LastSaid & { room: string }
  lastRoom?: { room: string; at: string }
  rooms: TalkRoom[]
}

export interface Talk {
  projects: TalkProject[]
}

export interface KeptFromTalk {
  id: string
  text: string
  by: string[]
  at: string
  room?: string
  title: string
}

export interface FoundMessage extends LastSaid {
  conversationId: string
  messageId?: string
  room: string
  title: string
}

export interface FoundInTalk {
  found: FoundMessage[]
  more: number
}

export const READ_CHANGED = 'read-changed'
export const KEPT_CHANGED = 'kept-changed'

export const talkKeys = {
  all: () => ['talk'] as const,
  kept: (projectId: string) => [...talkKeys.all(), 'kept', projectId] as const,
  search: (projectId: string, words: string) => [...talkKeys.all(), 'search', projectId, words] as const,
}

export const getKept = (projectId: string): Promise<KeptFromTalk[]> =>
  api.get<{ kept: KeptFromTalk[] }>(apiPath`/projects/${projectId}/kept`).then((r) => r.data.kept)

export const searchTalk = (projectId: string, words: string): Promise<FoundInTalk> =>
  api.get<FoundInTalk>(apiPath`/projects/${projectId}/talk/search`, { params: { q: words } }).then((r) => r.data)

export const getTalk = (): Promise<Talk> => api.get<Talk>('/talk').then((r) => r.data)
