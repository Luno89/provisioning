import { useCallback } from 'react';
import { useSoughtStore } from '../../stores/sought';

export function SoughtLine({ here, onShown }: { here: boolean; onShown?: (() => void) | undefined }) {
  const placed = useCallback((line: HTMLParagraphElement | null) => {
    if (!line) return;
    onShown?.();
    line.scrollIntoView?.({ block: 'center' });
    useSoughtStore.getState().shown();
  }, [onShown]);
  return here
    ? <p ref={placed} role="status" className="my-2 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-1 text-[12px] text-emerald-200">The message you looked for</p>
    : <p ref={placed} role="status" className="my-2 text-[12px] text-amber-200">The message you looked for is no longer in this room.</p>;
}
