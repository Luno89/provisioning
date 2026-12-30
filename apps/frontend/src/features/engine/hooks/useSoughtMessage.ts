import { useState } from 'react';
import { useSoughtStore } from '../stores/sought';

export interface SoughtMessage {
  conversationId: string;
  messageId: string;
  here: boolean;
  time: number;
}

export function useSoughtMessage({ conversationId, messages, reading }: {
  conversationId: string | null;
  messages: readonly { id?: string | undefined }[];
  reading: boolean;
}): SoughtMessage | undefined {
  const sought = useSoughtStore((state) => state.sought);
  const [looked, setLooked] = useState<SoughtMessage | undefined>(undefined);
  if (sought && !reading && sought.conversationId === conversationId && sought.time !== looked?.time) {
    setLooked({ ...sought, here: messages.some((message) => message.id === sought.messageId) });
  }
  return looked?.conversationId === conversationId ? looked : undefined;
}
