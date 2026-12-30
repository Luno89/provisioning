import { useQuery } from '@tanstack/react-query';
import { groveKeys, itemChatAddress, listLeaves } from '../../projects';
import { unreadOf, type Unread } from '../../../shared/lib/unread.js';
import type { ChatConversation } from '../api/chat-pack.js';

export type StoryChat = { at: 'chat' } | { at: 'story'; address: string } | { at: 'unknown' };

export function useStoryChats({ conversations, reading }: { conversations: ChatConversation[]; reading: boolean }): {
  unread: Unread | undefined;
  placeOf: (conversationId: string) => StoryChat;
} {
  const onStories = conversations.some((conversation) => conversation.kind === 'item' && Boolean(conversation.leafId));
  const leavesRead = useQuery({ queryKey: groveKeys.leaves(), queryFn: listLeaves, staleTime: 30_000, enabled: reading && onStories });
  return {
    unread: unreadOf({ stories: leavesRead }),
    placeOf: (conversationId) => {
      const conversation = conversations.find((one) => one.id === conversationId);
      if (conversation?.kind !== 'item') return { at: 'chat' };
      if (conversation.leafId && !leavesRead.data) return { at: 'unknown' };
      const address = itemChatAddress(conversation, leavesRead.data ?? []);
      return address ? { at: 'story', address } : { at: 'chat' };
    },
  };
}
