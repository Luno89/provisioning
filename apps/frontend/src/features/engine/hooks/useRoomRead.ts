import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from 'react';
import { errorMessage } from '../../../api/client';
import { markRoomRead, type ChatConversation, type SinceLastHere } from '../api/chat-pack';

const watchPage = (changed: () => void): (() => void) => {
  document.addEventListener('visibilitychange', changed);
  return () => document.removeEventListener('visibilitychange', changed);
};

const pageInSight = (): boolean => document.visibilityState === 'visible';

export interface RoomBeingRead {
  conversation: ChatConversation | null | undefined;
  fetching: boolean;
  atBottom: boolean;
  onRefused: (why: string) => void;
}

export function useRoomRead({ conversation, fetching, atBottom, onRefused }: RoomBeingRead): SinceLastHere | undefined {
  const inSight = useSyncExternalStore(watchPage, pageInSight);
  const room = conversation && (conversation.projectId ?? conversation.treeId) ? conversation.id : undefined;
  const latest = room ? conversation?.messages?.at(-1)?.id : undefined;
  const [missed, setMissed] = useState<{ room: string; since: SinceLastHere } | undefined>(undefined);
  const marked = useRef<{ room: string; upTo: string } | undefined>(undefined);
  const arriving = useRef(true);
  const refused = useEffectEvent(onRefused);

  useEffect(() => {
    if (!inSight) {
      arriving.current = true;
      return;
    }
    if (!room || !latest || fetching || !atBottom) return;
    if (marked.current?.room !== room) arriving.current = true;
    const arrived = arriving.current;
    arriving.current = false;
    if (marked.current?.room === room && marked.current.upTo === latest) return;
    marked.current = { room, upTo: latest };
    markRoomRead(room, latest).then(
      (since) => { if (arrived && since) setMissed({ room, since }); },
      (err: unknown) => refused(`Koala could not keep that you read this room: ${errorMessage(err)}`),
    );
  }, [inSight, room, latest, fetching, atBottom]);

  return missed && missed.room === room ? missed.since : undefined;
}
