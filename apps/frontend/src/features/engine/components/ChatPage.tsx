import { useRouter, type NavigateOptions } from '@tanstack/react-router';
import { useState, useEffect } from 'react';
import { parseHash } from '../../platform';
import { useShellStore } from '../../platform';
import ChatSurface from './ChatSurface.js';
import type { StoryAddress } from './Chat/ChatNotice.js';

const CHAT_PAGE = { title: 'Chat', about: 'You and Koala, for what is not about one project. Each project has its own chat, where Koala already knows the work.' };

function useSafeChatParams() {
  const router = useRouter({ warn: false });
  const getParams = (pathname = router?.state?.location?.pathname) => {
    if (pathname) {
      const parts = pathname.split('/').filter(Boolean);
      if (parts[0] === 'chat') return { conversationId: parts[1] };
    }
    const route = parseHash(typeof window !== 'undefined' ? window.location.hash : '');
    return { conversationId: route?.path[0] };
  };

  const [params, setParams] = useState(() => getParams());

  useEffect(() => {
    if (!router?.subscribe) return;
    return router.subscribe('onResolved', (evt) => {
      setParams(getParams(evt.toLocation.pathname));
    });
  }, [router]);

  return {
    conversationId: params.conversationId,
    navigate: router ? (opts: NavigateOptions) => router.navigate(opts) : null,
  };
}

export default function ChatPage() {
  const { conversationId, navigate } = useSafeChatParams();
  const setView = useShellStore((s) => s.setView);

  const handleOpenTree = (treeId: string) => {
    setView('projects');
    window.location.hash = `#/projects/${treeId}/board`;
    if (navigate) {
      void navigate({ to: '/projects/$projectId/$tab', params: { projectId: treeId, tab: 'board' } });
    }
  };

  const handleOpenStory = ({ treeId, branchId, leafId }: StoryAddress) => {
    setView('projects');
    window.location.hash = `#/projects/${treeId}/board/${branchId}/${leafId}`;
    if (navigate) {
      void navigate({ to: '/projects/$projectId/board/$branchId/$leafId', params: { projectId: treeId, branchId, leafId } });
    }
  };

  const handleOpenStoryChat = (address: string) => {
    const path = address.replace(/^#/, '');
    setView('projects');
    window.location.hash = `#${path}`;
    if (navigate) void navigate({ to: path as NonNullable<NavigateOptions['to']> });
  };

  const handleConversationChange = (convId: string | null) => {
    const hash = convId ? `#/chat/${convId}` : '#/chat';
    window.location.hash = hash;
    if (navigate) {
      if (convId) {
        void navigate({ to: '/chat/$conversationId', params: { conversationId: convId } });
      } else {
        void navigate({ to: '/chat' });
      }
    }
  };

  return (
    <ChatSurface
      page={CHAT_PAGE}
      onOpenStoryChat={handleOpenStoryChat}
      conversationId={conversationId}
      onOpenTree={handleOpenTree}
      onOpenStory={handleOpenStory}
      onConversationChange={handleConversationChange}
    />
  );
}