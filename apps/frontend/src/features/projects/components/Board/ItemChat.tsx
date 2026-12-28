import type { ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ChatSurface } from '../../../engine'
import KoalaLoading from '../../../../shared/components/KoalaLoading'
import type { StoryAddress } from '../../../engine'
import { itemChatKeys, openItemChat, type ChatItemKind } from '../../api/item-chats'
import { nothingRead, unreadOf } from '../../../../shared/lib/unread'
import ReadFailed from '../../../../shared/components/ReadFailed'

export function ItemChat({ kind, id, intro, onOpenTree, onOpenStory }: {
  kind: ChatItemKind
  id: string
  intro: ReactNode
  onOpenTree?: ((treeId: string) => void) | undefined
  onOpenStory?: ((story: StoryAddress) => void) | undefined
}) {
  const chat = useQuery({ queryKey: itemChatKeys.of(kind, id), queryFn: () => openItemChat(kind, id), staleTime: Infinity })
  if (chat.isLoading) return <KoalaLoading label="Opening its chat…" />
  const unread = unreadOf({ [`chat about this ${kind}`]: chat })
  if (nothingRead(unread)) return <ReadFailed unread={unread} className="p-3" />
  if (!chat.data) return <KoalaLoading label="Opening its chat…" />
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="item-chat">
      {unread && <ReadFailed unread={unread} className="p-3" />}
      <div className="min-h-0 flex-1">
        <ChatSurface key={chat.data.id} conversationId={chat.data.id} hideSidebar pinned intro={intro} onOpenTree={onOpenTree} onOpenStory={onOpenStory} />
      </div>
    </div>
  )
}

export default ItemChat
