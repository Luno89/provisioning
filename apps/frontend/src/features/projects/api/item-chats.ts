import { api } from '../../../api/client'
import { apiPath } from '@koala/engine-core/url-path'

export type ChatItemKind = 'story' | 'feature'

export const itemChatKeys = {
  of: (kind: ChatItemKind, id: string) => ['item-chat', kind, id] as const,
}

export const openItemChat = (kind: ChatItemKind, id: string): Promise<{ id: string; title: string }> =>
  api.post<{ id: string; title: string }>(apiPath`/items/${kind}/${id}/chat`, {}).then((r) => r.data)

