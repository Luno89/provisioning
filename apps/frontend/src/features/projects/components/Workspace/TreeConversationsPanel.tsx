import { useQuery } from '@tanstack/react-query'
import { MessageSquare, Plus } from 'lucide-react'
import { chatPackKeys, listChatConversations, type ConversationBinding } from '../../../engine'
import type { SelectedEntity } from './shared.js'
import { unreadOf } from '../../../../shared/lib/unread'
import ReadFailed from '../../../../shared/components/ReadFailed'

export function TreeConversationsPanel({
  binding, selected, onSelect, onNew, creating,
}: {
  binding: ConversationBinding
  selected: SelectedEntity
  onSelect: (conversationId: string) => void
  onNew?: (() => void) | undefined
  creating?: boolean
}) {
  const conversationsRead = useQuery({
    queryKey: chatPackKeys.conversations(),
    queryFn: listChatConversations,
    refetchInterval: 15_000,
  })
  const unread = unreadOf({ conversations: conversationsRead })
  const mine = (conversationsRead.data ?? []).filter((conversation) => conversation.kind !== 'channel' && conversation.kind !== 'item' && (binding.treeId
    ? conversation.treeId === binding.treeId
    : Boolean(binding.projectId) && conversation.projectId === binding.projectId))

  return (
    <div className="p-2" data-testid="tree-conversations">
      {unread && <ReadFailed unread={unread} className="px-1 py-1" />}
      {conversationsRead.isSuccess && mine.length === 0 && <div className="px-1 py-1 text-[12px] text-slate-500">No conversations here yet.</div>}
      {mine.map((conversation) => {
        const isSelected = selected.kind === 'conversation' && selected.id === conversation.id
        return (
          <button
            key={conversation.id}
            type="button"
            onClick={() => onSelect(conversation.id)}
            className={`w-full flex items-center gap-1.5 py-1 px-2 rounded-md cursor-pointer text-[12px] text-left ${isSelected ? 'bg-[var(--bark-700)] text-slate-100' : 'text-slate-300 hover:bg-[var(--bark-800)]'}`}
          >
            <MessageSquare size={12} className="text-slate-500 shrink-0" />
            <span className="truncate flex-1 min-w-0">{conversation.title}</span>
          </button>
        )
      })}
      {onNew && <button
        type="button"
        onClick={onNew}
        disabled={creating}
        className="mt-1 flex items-center gap-1.5 py-1 px-2 rounded-md text-[12px] text-slate-500 hover:text-slate-200 hover:bg-[var(--bark-800)] cursor-pointer disabled:opacity-50"
      >
        <Plus size={12} /> New conversation
      </button>}
    </div>
  )
}
