import { useRouter } from '@tanstack/react-router';
import { useState, useEffect } from 'react';
import { formatHash, parseHash } from '../../platform';
import { projectHash } from '../../projects';
import ChatSurface from './ChatSurface.js';
import type { StoryAddress } from './Chat/ChatNotice.js';

const CHAT_PAGE = { title: 'Chat', about: 'You and Koala, for what is not about one project. Each project has its own chat, where Koala already knows the work.' };

function useOpenConversation(): string | undefined {
  const router = useRouter({ warn: false });
  const conversationAt = (pathname = router?.state?.location?.pathname) => {
    if (pathname) {
      const parts = pathname.split('/').filter(Boolean);
      if (parts[0] === 'chat') return parts[1];
    }
    const route = parseHash(typeof window !== 'undefined' ? window.location.hash : '');
    return route?.path[0];
  };

  const [conversationId, setConversationId] = useState(() => conversationAt());

  useEffect(() => {
    if (!router?.subscribe) return;
    return router.subscribe('onResolved', (evt) => {
      setConversationId(conversationAt(evt.toLocation.pathname));
    });
  }, [router]);

  return conversationId;
}

const goTo = (hash: string): void => {
  window.location.hash = hash;
};

export default function ChatPage() {
  const conversationId = useOpenConversation();

  return (
    <ChatSurface
      page={CHAT_PAGE}
      onOpenStoryChat={goTo}
      conversationId={conversationId}
      onOpenTree={(treeId: string) => goTo(projectHash({ id: treeId, tab: 'board' }))}
      onOpenStory={({ treeId, branchId, leafId }: StoryAddress) => goTo(projectHash({ id: treeId, tab: 'board', branchId, leafId }))}
      onConversationChange={(id: string | null) => goTo(formatHash('chat', id ? [id] : []))}
    />
  );
}
