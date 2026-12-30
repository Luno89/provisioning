import { api } from '../../../api/client'
import { apiPath } from '@koala/engine-core/url-path'
import type { SentAttachment } from '../../files'

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `ProjectRooms`, which GET /api/projects/:id/rooms answers, in
 * apps/backend/src/projects/lib/project-rooms.ts.
 */
export interface ProjectRooms {
  general: { id: string; title: string }
  chats: { id: string; title: string; updatedAt?: string; messageCount: number }[]
}

export const projectRoomKeys = {
  of: (projectId: string) => ['project-rooms', projectId] as const,
}

export const getProjectRooms = (projectId: string): Promise<ProjectRooms> =>
  api.get<ProjectRooms>(apiPath`/projects/${projectId}/rooms`).then((r) => r.data)

export const startProjectChat = (projectId: string): Promise<{ id: string; title: string }> =>
  api.post<{ id: string; title: string }>(apiPath`/projects/${projectId}/rooms`, {}).then((r) => r.data)

export const postChannelMessage = (conversationId: string, content: string, attachments: SentAttachment[] = []): Promise<void> =>
  api.post(apiPath`/conversations/${conversationId}/messages`, { content, ...(attachments.length ? { attachments } : {}) }).then(() => undefined)

export const mentionsKoala = (text: string): boolean => /(^|\s)@koala\b/i.test(text)
