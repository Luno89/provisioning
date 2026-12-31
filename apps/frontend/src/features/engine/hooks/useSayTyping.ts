import { useEffect } from 'react';
import { followConnection, sayNow } from '../../platform';
import { SAY_TYPING } from '../../projects';

export function useSayTyping(conversationId: string | undefined, typing: boolean): void {
  useEffect(() => {
    if (!conversationId || !typing) return undefined;
    const say = (now: boolean) => sayNow(SAY_TYPING, { conversationId, typing: now });
    const stop = followConnection({ connected: () => say(true) });
    say(true);
    return () => {
      stop();
      say(false);
    };
  }, [conversationId, typing]);
}
