import { Fragment } from 'react';
import { useCan, useShellStore } from '../features/platform';
import { ChevronDown, ChevronRight } from 'lucide-react';
import ReadFailed from '../shared/components/ReadFailed';
import { unreadOf } from '../shared/lib/unread';
import { useQuery } from '@tanstack/react-query';
import { UnreadCount, countedIn, listTrees, groveKeys, placeIdOfTree, useTalk } from '../features/projects';
import { useNeedsYouCount } from '../features/home';
import { isAt, menuFor, type MenuEntry } from './menu';
import { useMenu } from './useMenu';
import SignedIn from './SignedIn';
import ProjectsOn from './ProjectsOn';
import SeenByOwner from './SeenByOwner';
import Brand from './Brand';

export default function Sidebar({ onLogout }: { onLogout: () => void }) {
  const projectsOpen = useShellStore((s) => s.projectsOpen);
  const setProjectsOpen = useShellStore((s) => s.setProjectsOpen);

  const { pathname, go } = useMenu();
  const uses = useCan()('use');
  const entries = menuFor(uses);

  const activePlaceId = pathname.startsWith('/projects/') ? decodeURIComponent(pathname.split('/')[2] ?? '') : undefined;
  const onProjects = pathname === '/projects' || pathname.startsWith('/projects/');

  const treesRead = useQuery({
    queryKey: groveKeys.trees(),
    queryFn: listTrees,
    staleTime: 30_000,
  });
  const trees = treesRead.data ?? [];
  const projectsListed = trees.filter((tree, at) => tree.projectIds?.length && trees.findIndex((other) => placeIdOfTree(other) === placeIdOfTree(tree)) === at);

  const treesUnread = unreadOf({ projects: treesRead });
  const listedHere = projectsOpen ? projectsListed.slice(0, 6) : [];
  const talk = useTalk();
  const notListed = (talk.projects ?? []).filter((project) => !listedHere.some((tree) => placeIdOfTree(tree) === project.id));

  const needsYou = useNeedsYouCount({ enabled: uses });

  const groupHeader = (active: boolean) =>
    `w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[7px] text-[13.5px] transition-colors cursor-pointer ${
      active ? 'bg-[var(--leaf-stem)] text-white' : 'text-slate-300 hover:bg-[var(--bark-700)]'}`;

  const listed = 'w-full flex items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-lg text-xs text-left transition-colors truncate cursor-pointer';
  const listedLook = (selected: boolean) => (selected
    ? 'bg-[var(--bark-600)] text-emerald-300 font-semibold'
    : 'text-slate-400 hover:text-slate-200 hover:bg-[var(--bark-700)]');

  const press = (entry: MenuEntry) => {
    if (entry.id === 'projects') {
      if (onProjects) return setProjectsOpen((open) => !open);
      setProjectsOpen(true);
    }
    go(entry.view, entry.path);
  };

  const chevron = (open: boolean) => (open
    ? <ChevronDown size={13} className="text-slate-400" />
    : <ChevronRight size={13} className="text-slate-400" />);

  const plans = (
    <>
      {projectsOpen && treesUnread && <ReadFailed unread={treesUnread} className="ml-3 px-3 py-1 text-xs" />}
      {listedHere.length > 0 && (
        <div className="ml-3 pl-3 border-l border-[var(--bark-600)] space-y-0.5">
          {listedHere.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => go('projects', `/projects/${placeIdOfTree(t)}`)}
              className={`${listed} ${listedLook(onProjects && (activePlaceId === t.id || activePlaceId === placeIdOfTree(t)))}`}
              title={t.name}
            >
              <span className="truncate flex-1">{t.name || 'Untitled'}</span>
              {talk.of(placeIdOfTree(t))?.unread
                ? <UnreadCount counted={talk.of(placeIdOfTree(t))} />
                : <span className="text-[10px] text-slate-500 shrink-0">{t.branchCount}</span>}
            </button>
          ))}
        </div>
      )}
    </>
  );

  const draw = (entry: MenuEntry) => {
    const current = isAt(entry, { pathname });
    return (
      <Fragment key={entry.id}>
        <button type="button" onClick={() => press(entry)} aria-current={current ? 'page' : undefined} className={groupHeader(current)}>
          <entry.icon size={16} />
          <span className="flex-1 text-left">{entry.label}</span>
          {entry.id === 'projects' && <UnreadCount counted={countedIn(notListed)} />}
          {entry.id === 'projects' && chevron(projectsOpen)}
          {entry.id === 'home' && needsYou && (needsYou.count > 0 || needsYou.short) && <span className="rounded-full bg-amber-500/90 px-1.5 text-[10px] font-semibold text-[var(--bark-900)]" aria-label={needsYou.said}>{needsYou.count}{needsYou.short ? '+' : ''}</span>}
        </button>
        {entry.id === 'projects' && talk.unread && <ReadFailed unread={talk.unread} className="ml-3 px-3 py-1 text-xs" />}
        {entry.id === 'projects' && plans}
        {entry.id === 'home' && needsYou?.unread && <ReadFailed unread={needsYou.unread} className="ml-3 px-3 py-1 text-xs" />}
      </Fragment>
    );
  };

  const below = entries.filter((entry) => entry.group === 'below');

  return (
    <aside className="w-56 flex-none bg-[var(--bark-800)] border-r border-[var(--bark-600)] px-2.5 py-3.5 flex flex-col z-20 font-sans select-none">
      <div className="flex items-center gap-2.5 px-2 pb-3.5">
        <Brand size={32} />
      </div>

      <nav aria-label="Main" className="space-y-0.5 flex-1 overflow-y-auto">
        {entries.filter((entry) => entry.group === 'main').map(draw)}
        {below.length > 0 && <hr className="mx-1.5 my-2 border-0 border-t border-[var(--bark-600)]" />}
        {below.map(draw)}
      </nav>

      <div className="pt-3 border-t border-[var(--bark-600)] space-y-2">
        <SeenByOwner />
        <ProjectsOn />
        <SignedIn onSignOut={onLogout} />
      </div>
    </aside>
  );
}
