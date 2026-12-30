import { Button } from '../../../../shared/components/Button';
import { shownTime } from '../../../../shared/lib/shown-time';
import type { SinceLastHere } from '../../api/chat-pack';

export function SinceLastHereLine({ since, onCatchUp, busy }: { since: SinceLastHere; onCatchUp?: (() => void) | undefined; busy: boolean }) {
  return (
    <div className="my-3 flex flex-wrap items-center gap-3 rounded-md border border-[var(--bark-600)] bg-[var(--bark-800)] px-3 py-2 text-[12.5px] text-slate-300" data-testid="since-last-here">
      <span className="min-w-0 flex-1">Since you were last here, {shownTime(since.at)}: {since.messages} {since.messages === 1 ? 'message' : 'messages'}.</span>
      {onCatchUp && <Button small onClick={onCatchUp} disabled={busy}>Ask Koala to catch me up</Button>}
    </div>
  );
}
