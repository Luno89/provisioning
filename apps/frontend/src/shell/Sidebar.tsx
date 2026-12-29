import React, { useState, useEffect, startTransition } from 'react';
import { useRouter, type NavigateOptions } from '@tanstack/react-router';
import { projectsOnPlace, useCan, useShellStore, type ViewName } from '../features/platform';
import {
  Trees as TreesIcon, ChevronDown, ChevronRight,
  Plus, Trash2, GitBranch, Layers, Bot, Wrench, Network, Puzzle, Server, Cpu, 
} from 'lucide-react';
import { Koala } from '../shared/components/Koala';
import ReadFailed from '../shared/components/ReadFailed';
import { unreadOf } from '../shared/lib/unread';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { listChatConversations, deleteChatConversation, createChatConversation, chatPackKeys, type ChatConversation } from '../features/engine';
import { listLeaves, listTrees, groveKeys } from '../features/projects';
import { itemChatAddress } from '../features/projects';
import { parseHash, formatHash } from '../features/platform';
import { useRunning } from '../features/infrastructure';

export interface SidebarPage {
  id: string;
  label: string;
  icon: React.ComponentType<{ size?: number; className?: string }>;
}

function useSafeRouter() {
  const router = useRouter({ warn: false });
  const [pathname, setPathname] = useState(() => (router?.state?.location?.pathname as string) ?? null);

  useEffect(() => {
    if (!router?.subscribe) return;
    return router.subscribe('onResolved', (evt) => {
      setPathname(evt.toLocation.pathname);
    });
  }, [router]);

  return {
    pathname,
    navigate: router ? (opts: NavigateOptions) => router.navigate(opts) : null,
  };
}

const STUDIO_SECTIONS = [
  { path: 'agents', label: 'Agents', icon: Bot },
  { path: 'tools', label: 'Tools', icon: Wrench },
  { path: 'procedures', label: 'Procedures', icon: Network },
  { path: 'tree-types', label: 'Tree Types', icon: GitBranch },
  { path: 'extensions', label: 'Extensions', icon: Puzzle },
  { path: 'models', label: 'Models', icon: Cpu },
] as const;

export default function Sidebar({ pages, onLogout }: {
  pages: readonly SidebarPage[];
  onLogout: () => void;
}) {
  const view = useShellStore((s) => s.view);
  const setView = useShellStore((s) => s.setView);
  const koalaOpen = useShellStore((s) => s.koalaOpen);
  const setKoalaOpen = useShellStore((s) => s.setKoalaOpen);
  const projectsOpen = useShellStore((s) => s.projectsOpen);
  const setProjectsOpen = useShellStore((s) => s.setProjectsOpen);

  const { pathname: routerPath, navigate } = useSafeRouter();
  const uses = useCan()('use');
  const projectsOn = useQuery({ queryKey: ['auth', 'projects-on'], queryFn: projectsOnPlace, staleTime: Infinity });

  const [currentHash, setCurrentHash] = useState(() => (typeof window !== 'undefined' ? window.location.hash : ''));

  useEffect(() => {
    const handleHash = () => setCurrentHash(window.location.hash);
    window.addEventListener('hashchange', handleHash);
    window.addEventListener('popstate', handleHash);
    return () => {
      window.removeEventListener('hashchange', handleHash);
      window.removeEventListener('popstate', handleHash);
    };
  }, []);

  const route = parseHash(currentHash);

  const activeConvId = routerPath
    ? (routerPath.startsWith('/chat/') ? routerPath.split('/')[2] : undefined)
    : (view === 'chat' ? route?.path[0] : undefined);

  const activeTreeId = routerPath
    ? (routerPath.startsWith('/projects/tree/') ? routerPath.split('/')[3] : undefined)
    : (view === 'projects' && route?.path[0] === 'tree' ? route?.path[1] : undefined);

  const isCurrentView = (id: string) => {
    if (routerPath) {
      if (id === 'chat') return routerPath === '/chat' || routerPath.startsWith('/chat/');
      if (id === 'projects') return routerPath === '/projects' || routerPath.startsWith('/projects/');
      return routerPath === `/${id}` || routerPath.startsWith(`/${id}/`);
    }
    return view === id || `${view}/${route?.path[0] ?? ''}` === id;
  };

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

  const navigateTo = (targetView: ViewName, hashOrPath?: string) => {
    startTransition(() => {
      setView(targetView);
      const target = hashOrPath ?? formatHash(targetView);
      const cleanPath = target.replace(/^#/, '');
      const hash = target.startsWith('#') ? target : `#${target}`;
      window.location.hash = hash;
      setCurrentHash(hash);
      if (navigate) {
        void navigate({ to: cleanPath as NonNullable<NavigateOptions['to']> });
      }
    });
  };

  const newConversation = useMutation({
    mutationFn: () => createChatConversation('New conversation'),
    onSuccess: (created) => {
      void qc.invalidateQueries({ queryKey: chatPackKeys.conversations() });
      navigateTo('chat', `#/chat/${created.id}`);
    },
  });

  const deleteConversation = useMutation({
    mutationFn: (id: string) => deleteChatConversation(id),
    onSuccess: (_, deletedId) => {
      void qc.invalidateQueries({ queryKey: chatPackKeys.conversations() });
      if (activeConvId === deletedId) navigateTo('chat', '#/chat');
    },
  });

  const groupHeader = (active: boolean) =>
    `w-full flex items-center gap-2.5 px-3 py-2 rounded-md text-xs font-medium transition-colors cursor-pointer ${
      active ? 'bg-[var(--leaf-stem)] text-white' : 'text-slate-300 hover:bg-[var(--bark-700)]'}`;

  return (
    <aside className="w-60 bg-[var(--bark-800)] border-r border-[var(--bark-600)] p-4 flex flex-col z-20 font-sans select-none">
      <div className="flex items-center gap-2.5 mb-6">
        <Koala size={34} mood="idle" />
        <div className="leading-none">
          <h1 className="text-base font-bold tracking-tight text-slate-100">NO WRINKLES</h1>
          <p className="text-[11px] text-[var(--leaf)] font-medium mt-1">Platform Operations</p>
        </div>
      </div>

      <nav className="space-y-1 flex-1 overflow-y-auto">
        {uses && <button
          type="button"
          onClick={() => {
            if (isCurrentView('chat')) {
              setKoalaOpen((o) => !o);
            } else {
              navigateTo('chat', '#/chat');
              setKoalaOpen(true);
            }
          }}
          className={groupHeader(isCurrentView('chat'))}
        >
          <Koala size={18} mood={isCurrentView('chat') ? 'happy' : 'idle'} />
          <span className="flex-1 text-left">Koala</span>
          {isCurrentView('chat') && (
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
          )}
          {koalaOpen
            ? <ChevronDown size={13} className="text-slate-400" />
            : <ChevronRight size={13} className="text-slate-400" />}
        </button>}

        {uses && koalaOpen && chatsUnread && <ReadFailed unread={chatsUnread} className="ml-3 px-3 py-1 text-xs" />}
        {uses && koalaOpen && conversations.length > 0 && (
          <div className="ml-3 pl-3 border-l border-[var(--bark-600)] space-y-0.5 my-1.5 animate-in fade-in duration-200">
            <div className="px-2 py-1 text-[10px] font-semibold text-slate-400 uppercase tracking-wider">
              Recent Chats
            </div>
            {recent.map((c) => {
              const isSelected = isCurrentView('chat') && activeConvId === c.id;
              const itemAddress = itemChatAddress(c, leaves);

              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => (itemAddress ? navigateTo('projects', itemAddress) : navigateTo('chat', `#/chat/${c.id}`))}
                  className={`group w-full flex items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-lg text-xs text-left transition-colors truncate cursor-pointer ${
                    isSelected
                      ? 'bg-[var(--bark-600)] text-emerald-300 font-semibold'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-[var(--bark-700)]'
                  }`}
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

        <button
          type="button"
          onClick={() => {
            if (isCurrentView('projects')) {
              setProjectsOpen((o) => !o);
            } else {
              navigateTo('projects');
              setProjectsOpen(true);
            }
          }}
          className={groupHeader(isCurrentView('projects'))}
        >
          <TreesIcon size={16} />
          <span className="flex-1 text-left">Projects</span>
          {projectsOpen
            ? <ChevronDown size={13} className="text-slate-400" />
            : <ChevronRight size={13} className="text-slate-400" />}
        </button>

        {projectsOpen && treesUnread && <ReadFailed unread={treesUnread} className="ml-3 px-3 py-1 text-xs" />}
        {projectsOpen && trees.length > 0 && (
          <div className="ml-3 pl-3 border-l border-[var(--bark-600)] space-y-0.5">
            {trees.slice(0, 6).map((t) => {
              const isSelected = isCurrentView('projects') && activeTreeId === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => navigateTo('projects', `#/projects/tree/${t.id}`)}
                  className={`w-full flex items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-lg text-xs text-left transition-colors truncate cursor-pointer ${
                    isSelected
                      ? 'bg-[var(--bark-600)] text-emerald-300 font-semibold'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-[var(--bark-700)]'
                  }`}
                  title={t.name}
                >
                  <span className="truncate flex-1">{t.name || 'Untitled'}</span>
                  <span className="text-[10px] text-slate-500 shrink-0">{t.branchCount}</span>
                </button>
              );
            })}
          </div>
        )}

        {uses && <>
        <button
          type="button"
          onClick={() => navigateTo('studio', '#/studio/agents')}
          className={groupHeader(isCurrentView('studio'))}
        >
          <Layers size={16} />
          <span className="flex-1 text-left">Studio</span>
        </button>

        <div className="ml-3 pl-3 border-l border-[var(--bark-600)] space-y-0.5">
          {STUDIO_SECTIONS.map((section) => (
            <button
              key={section.path}
              type="button"
              onClick={() => navigateTo('studio', `#/studio/${section.path}`)}
              className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md text-xs transition-colors cursor-pointer ${
                isCurrentView(`studio/${section.path}`)
                  ? 'bg-[var(--bark-600)] text-slate-100 font-medium'
                  : 'text-slate-400 hover:bg-[var(--bark-700)] hover:text-slate-200'
              }`}
            >
              <section.icon size={14} className="text-[var(--leaf)]" /> {section.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => navigateTo('infrastructure')}
          className={groupHeader(isCurrentView('infrastructure'))}
        >
          <Server size={16} />
          <span className="flex-1 text-left">Infrastructure</span>
          {running > 0 && <span className="rounded-full bg-[var(--bark-600)] px-1.5 text-[10px] text-slate-200" aria-label={`${running} running`}>{running}</span>}
        </button>
        {runningRead.unread && <ReadFailed unread={runningRead.unread} className="ml-3 px-3 py-1 text-xs" />}

        {pages.map((page) => (
          <button
            key={page.id}
            type="button"
            onClick={() => navigateTo(page.id as ViewName)}
            className={groupHeader(isCurrentView(page.id))}
          >
            <page.icon size={16} />
            <span className="flex-1 text-left">{page.label}</span>
          </button>
        ))}
        </>}
      </nav>

      <div className="pt-3 border-t border-[var(--bark-600)] space-y-2">
        {!uses && <p className="px-3 text-[11px] text-slate-500">This Koala&apos;s owner sees when, and from which device and address, you sign in here. Each sign-in stays visible to them for a year, also after you leave.</p>}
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
