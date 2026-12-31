import { useShellStore } from '../../../platform';
import { typingSaid, useTypingStore } from '../../../projects';

export function TypingLine({ conversationId }: { conversationId: string }) {
  const me = useShellStore((state) => state.user?.id);
  const typing = useTypingStore((state) => state.typing);
  const said = typingSaid(typing.filter((one) => one.conversationId === conversationId && one.personId !== me));
  return (
    <div aria-live="polite">
      {said && <p className="px-1 pb-1 text-[12px] text-slate-400" data-testid="typing">{said}</p>}
    </div>
  );
}

export default TypingLine;
