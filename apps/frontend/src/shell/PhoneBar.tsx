import { useEffect } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { useNeedsYouCount } from '../features/home';
import { useCan, useShellStore } from '../features/platform';
import { UnreadCount, countedIn, useTalk } from '../features/projects';
import { barOf, isAt, menuFor, moreOf } from './menu';
import { useMenu } from './useMenu';

const place = (current: boolean) =>
  `relative flex flex-1 cursor-pointer flex-col items-center gap-[3px] pt-2 pb-[9px] text-[11px] ${current ? 'text-[var(--leaf-light)]' : 'text-slate-400'}`;

export default function PhoneBar() {
  const uses = useCan()('use');
  const entries = menuFor(uses);
  const needsYou = useNeedsYouCount({ enabled: uses });
  const talk = useTalk();
  const { pathname, go } = useMenu();
  const moreOpen = useShellStore((s) => s.moreOpen);
  const toggleMore = useShellStore((s) => s.toggleMore);
  const closeMore = useShellStore((s) => s.closeMore);

  useEffect(() => closeMore, [closeMore]);

  const onMore = moreOpen || moreOf(entries).some((entry) => isAt(entry, { pathname }));

  return (
    <nav aria-label="Main" className="flex flex-none select-none border-t border-[var(--bark-600)] bg-[var(--bark-800)] pb-[env(safe-area-inset-bottom)] font-sans">
      {barOf(entries).map((entry) => {
        const current = !moreOpen && isAt(entry, { pathname });
        return (
          <button key={entry.id} type="button" aria-current={current ? 'page' : undefined} onClick={() => { closeMore(); go(entry.view, entry.path); }} className={place(current)}>
            <entry.icon size={18} />
            {entry.label}
            {entry.id === 'projects' && <UnreadCount counted={countedIn(talk.projects ?? [])} className="absolute right-[calc(50%-26px)] top-1" />}
            {entry.id === 'home' && needsYou && (needsYou.count > 0 || needsYou.short) && (
              <span className="absolute right-[calc(50%-22px)] top-1 rounded-full bg-amber-500/90 px-1.5 text-[10px] font-semibold text-[var(--bark-900)]" aria-label={needsYou.said}>{needsYou.count}{needsYou.short ? '+' : ''}</span>
            )}
          </button>
        );
      })}
      <button type="button" aria-expanded={moreOpen} aria-controls="more" aria-current={onMore ? 'page' : undefined} onClick={toggleMore} className={place(onMore)}>
        <MoreHorizontal size={18} />
        More
      </button>
    </nav>
  );
}
