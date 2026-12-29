import { api } from '../../../api/client'

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `Talk`, which GET /api/talk answers, in apps/backend/src/projects/lib/talk.ts, and `READ_CHANGED` in
 * apps/backend/src/engine-host/temporal/stream-worker.ts. `api/talk.integration.test.ts` holds the two equal.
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

export const READ_CHANGED = 'read-changed'

export const talkKeys = {
  all: () => ['talk'] as const,
}

export const getTalk = (): Promise<Talk> => api.get<Talk>('/talk').then((r) => r.data)
