import { Fragment } from 'react';
import { projectsOnPlace, useCan, useShellStore } from '../features/platform';
import { ChevronDown, ChevronRight, Plus, Trash2 } from 'lucide-react';
import { Koala } from '../shared/components/Koala';
import ReadFailed from '../shared/components/ReadFailed';
import { unreadOf } from '../shared/lib/unread';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { listChatConversations, deleteChatConversation, createChatConversation, chatPackKeys, type ChatConversation } from '../features/engine';
import { listLeaves, listTrees, groveKeys } from '../features/projects';
import { itemChatAddress } from '../features/projects';
import { useRunning } from '../features/infrastructure';
import { isAt, menuFor, type MenuEntry } from './menu';
import { useMenu } from './useMenu';

export default function Sidebar({ onLogout }: { onLogout: () => void }) {
  const koalaOpen = useShellStore((s) => s.koalaOpen);
  const setKoalaOpen = useShellStore((s) => s.setKoalaOpen);
  const projectsOpen = useShellStore((s) => s.projectsOpen);
  const setProjectsOpen = useShellStore((s) => s.setProjectsOpen);

  const { pathname, go } = useMenu();
  const uses = useCan()('use');
  const entries = menuFor(uses);
  const projectsOn = useQuery({ queryKey: ['auth', 'projects-on'], queryFn: projectsOnPlace, staleTime: Infinity });

  const activeConvId = pathname.startsWith('/chat/') ? pathname.split('/')[2] : undefined;
  const activeTreeId = pathname.startsWith('/projects/tree/') ? pathname.split('/')[3] : undefined;
  const onChat = pathname === '/chat' || pathname.startsWith('/chat/');
  const onProjects = pathname === '/projects' || pathname.startsWith('/projects/');

  const qc = useQueryClient();

  const conversationsRead = useQuery<ChatConversation[]>({
    queryKey: chatPackKeys.conversations(),
    queryFn: listChatConversations,
    staleTime: 30_000,
    enabled: uses,
  });
  const conversations = conversationsRead.data ?? [];

  const treesRead = useQuery({
    queryKey: groveKeys.trees(),
    queryFn: listTrees,
    staleTime: 30_000,
  });
  const trees = treesRead.data ?? [];

  const recent = conversations.slice(0, 6);
  const leavesRead = useQuery({
    queryKey: groveKeys.leaves(),
    queryFn: listLeaves,
    staleTime: 30_000,
    enabled: recent.some((conversation) => conversation.kind === 'item' && Boolean(conversation.leafId)),
  });
  const leaves = leavesRead.data ?? [];
  const chatsUnread = unreadOf({ 'recent chats': conversationsRead, stories: leavesRead });
  const treesUnread = unreadOf({ projects: treesRead });
  const projectsOnUnread = unreadOf({ 'place of the projects you are on': projectsOn });

  const runningRead = useRunning({ enabled: uses })
  const running = runningRead.data?.items.length ?? 0

  const newConversation = useMutation({
    mutationFn: () => createChatConversation('New conversation'),
    onSuccess: (created) => {
      void qc.invalidateQueries({ queryKey: chatPackKeys.conversations() });
      go('chat', `/chat/${created.id}`);
    },
  });

  const deleteConversation = useMutation({
    mutationFn: (id: string) => deleteChatConversation(id),
    onSuccess: (_, deletedId) => {
      void qc.invalidateQueries({ queryKey: chatPackKeys.conversations() });
      if (activeConvId === deletedId) go('chat', '/chat');
    },
  });

  const groupHeader = (active: boolean) =>
    `w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[7px] text-[13.5px] transition-colors cursor-pointer ${
      active ? 'bg-[var(--leaf-stem)] text-white' : 'text-slate-300 hover:bg-[var(--bark-700)]'}`;

  const listed = 'w-full flex items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-lg text-xs text-left transition-colors truncate cursor-pointer';
  const listedLook = (selected: boolean) => (selected
    ? 'bg-[var(--bark-600)] text-emerald-300 font-semibold'
    : 'text-slate-400 hover:text-slate-200 hover:bg-[var(--bark-700)]');

  const press = (entry: MenuEntry) => {
    if (entry.id === 'chat') {
      if (onChat) return setKoalaOpen((open) => !open);
      setKoalaOpen(true);
    }
    if (entry.id === 'projects') {
      if (onProjects) return setProjectsOpen((open) => !open);
      setProjectsOpen(true);
    }
    go(entry.view, entry.path);
  };

  const chevron = (open: boolean) => (open
    ? <ChevronDown size={13} className="text-slate-400" />
    : <ChevronRight size={13} className="text-slate-400" />);

  const newChat = (
    <span
      role="button"
      tabIndex={0}
      onClick={(e) => {
        e.stopPropagation();
        if (!newConversation.isPending) newConversation.mutate();
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.stopPropagation();
        e.preventDefault();
        if (!newConversation.isPending) newConversation.mutate();
      }}
      className="p-1 text-emerald-300 hover:text-white rounded hover:bg-emerald-800/40 transition-colors cursor-pointer"
      title="New chat"
      aria-label="New chat"
    >
      <Plus size={13} />
    </span>
  );

  const recentChats = (
    <>
      {koalaOpen && chatsUnread && <ReadFailed unread={chatsUnread} className="ml-3 px-3 py-1 text-xs" />}
      {koalaOpen && conversations.length > 0 && (
        <div className="ml-3 pl-3 border-l border-[var(--bark-600)] space-y-0.5 my-1.5 animate-in fade-in duration-200">
          <div className="px-2 py-1 text-[10px] font-semibold text-slate-400 uppercase tracking-wider">
            Recent Chats
          </div>
          {recent.map((c) => {
            const itemAddress = itemChatAddress(c, leaves);
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => (itemAddress ? go('projects', itemAddress) : go('chat', `/chat/${c.id}`))}
                className={`group ${listed} ${listedLook(onChat && activeConvId === c.id)}`}
                title={c.title}
              >
                <span className="truncate flex-1">{c.title || 'Untitled'}</span>
                <span
                  role="button"
                  tabIndex={0}
                  onClick={(e) => {
                    e.stopPropagation();
                    deleteConversation.mutate(c.id);
                  }}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter' && e.key !== ' ') return;
                    e.stopPropagation();
                    e.preventDefault();
                    deleteConversation.mutate(c.id);
                  }}
                  className="opacity-0 group-hover:opacity-100 shrink-0 p-0.5 rounded text-slate-500 hover:text-red-400 hover:bg-black/20 transition-all cursor-pointer"
                  title="Delete conversation"
                  aria-label="Delete conversation"
                >
                  <Trash2 size={11} />
                </span>
              </button>
            );
          })}
        </div>
      )}
    </>
  );

  const plans = (
    <>
      {projectsOpen && treesUnread && <ReadFailed unread={treesUnread} className="ml-3 px-3 py-1 text-xs" />}
      {projectsOpen && trees.length > 0 && (
        <div className="ml-3 pl-3 border-l border-[var(--bark-600)] space-y-0.5">
          {trees.slice(0, 6).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => go('projects', `/projects/tree/${t.id}`)}
              className={`${listed} ${listedLook(onProjects && activeTreeId === t.id)}`}
              title={t.name}
            >
              <span className="truncate flex-1">{t.name || 'Untitled'}</span>
              <span className="text-[10px] text-slate-500 shrink-0">{t.branchCount}</span>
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
          {entry.id === 'chat' && current && newChat}
          {entry.id === 'chat' && chevron(koalaOpen)}
          {entry.id === 'projects' && chevron(projectsOpen)}
          {entry.id === 'infrastructure' && running > 0 && <span className="rounded-full bg-[var(--bark-600)] px-1.5 text-[10px] text-slate-200" aria-label={`${running} running`}>{running}</span>}
        </button>
        {entry.id === 'chat' && recentChats}
        {entry.id === 'projects' && plans}
        {entry.id === 'infrastructure' && runningRead.unread && <ReadFailed unread={runningRead.unread} className="ml-3 px-3 py-1 text-xs" />}
        {entry.under && (
          <div className="ml-3 pl-3 border-l border-[var(--bark-600)] space-y-0.5">
            {entry.under.map((link) => (
              <button
                key={link.id}
                type="button"
                onClick={() => go(link.view, link.path)}
                className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md text-xs transition-colors cursor-pointer ${
                  isAt(link, { pathname })
                    ? 'bg-[var(--bark-600)] text-slate-100 font-medium'
                    : 'text-slate-400 hover:bg-[var(--bark-700)] hover:text-slate-200'
                }`}
              >
                <link.icon size={14} className="text-[var(--leaf)]" /> {link.label}
              </button>
            ))}
          </div>
        )}
      </Fragment>
    );
  };

  const below = entries.filter((entry) => entry.group === 'below');

  return (
    <aside className="w-56 flex-none bg-[var(--bark-800)] border-r border-[var(--bark-600)] px-2.5 py-3.5 flex flex-col z-20 font-sans select-none">
      <div className="flex items-center gap-2.5 px-2 pb-3.5">
        <Koala size={32} mood="idle" />
        <h1 className="text-base font-bold leading-none tracking-tight text-slate-100">Koala</h1>
      </div>

      <nav aria-label="Main" className="space-y-0.5 flex-1 overflow-y-auto">
        {entries.filter((entry) => entry.group === 'main').map(draw)}
        {below.length > 0 && <hr className="mx-1.5 my-2 border-0 border-t border-[var(--bark-600)]" />}
        {below.map(draw)}
      </nav>

      <div className="pt-3 border-t border-[var(--bark-600)] space-y-2">
        {projectsOnUnread && <ReadFailed unread={projectsOnUnread} className="px-3 py-1 text-xs" />}
        {projectsOn.data && (
          <a href={projectsOn.data} className="block px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-slate-100">Projects you&apos;re on</a>
        )}
        <button
          type="button"
          onClick={onLogout}
          className="w-full flex items-center gap-2 px-3 py-1.5 text-red-400 hover:bg-red-500/10 rounded-md transition-colors cursor-pointer text-xs font-medium"
        >
          Log Out
        </button>
      </div>
    </aside>
  );
}
