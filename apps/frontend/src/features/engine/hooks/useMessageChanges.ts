import { useEffect, useMemo, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { errorMessage } from '../../../api/client';
import { chatPackKeys, deleteMessage, editMessage, reactToMessage, unreactToMessage } from '../api/chat-pack';
import type { MessageChanges } from '../components/Chat/ChatMessageRow.js';

export function useMessageChanges(conversationId: string | null | undefined, onRefused: (why: string) => void): MessageChanges | undefined {
  const qc = useQueryClient();
  const refused = useRef(onRefused);
  useEffect(() => { refused.current = onRefused; });
  return useMemo(() => {
    if (!conversationId) return undefined;
    const then = (change: Promise<void>): void => {
      void change
        .catch((err: unknown) => refused.current(`That did not change the message: ${errorMessage(err)}`))
        .then(() => qc.invalidateQueries({ queryKey: chatPackKeys.conversation(conversationId) }));
    };
    return {
      react: (messageId, emoji, on) => then((on ? reactToMessage : unreactToMessage)(conversationId, messageId, emoji)),
      edit: (messageId, content) => then(editMessage(conversationId, messageId, content)),
      remove: (messageId) => then(deleteMessage(conversationId, messageId)),
    };
  }, [conversationId, qc]);
}
