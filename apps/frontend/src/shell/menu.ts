import type { ComponentType } from 'react';
import { Bot, Cloud, Cpu, GitBranch, LayoutGrid, Layers, MessageSquare, Monitor, Network, Puzzle, Server, Settings, Trees, Wrench } from 'lucide-react';
import type { ViewName } from '../features/platform';

export type MenuIcon = ComponentType<{ size?: number; className?: string }>;

export interface MenuLink {
  id: string;
  label: string;
  icon: MenuIcon;
  view: ViewName;
  path: string;
}

export interface MenuEntry extends MenuLink {
  for: 'everyone' | 'owner';
  group: 'main' | 'below';
  under?: readonly MenuLink[];
}

const studio = (place: string, label: string, icon: MenuIcon): MenuLink => ({ id: `studio/${place}`, label, icon, view: 'studio', path: `/studio/${place}` });

export const MENU: readonly MenuEntry[] = [
  { id: 'projects', label: 'Projects', icon: Trees, view: 'projects', path: '/projects', for: 'everyone', group: 'main' },
  { id: 'chat', label: 'Chat', icon: MessageSquare, view: 'chat', path: '/chat', for: 'owner', group: 'main' },
  { id: 'apps', label: 'Apps', icon: LayoutGrid, view: 'apps', path: '/apps', for: 'owner', group: 'main' },
  { id: 'machines', label: 'Machines', icon: Monitor, view: 'machines', path: '/machines', for: 'owner', group: 'main' },
  { id: 'infrastructure', label: 'Infrastructure', icon: Server, view: 'infrastructure', path: '/infrastructure', for: 'owner', group: 'main' },
  { id: 'accounts', label: 'Cloud providers', icon: Cloud, view: 'accounts', path: '/accounts', for: 'owner', group: 'main' },
  {
    id: 'studio', label: 'Studio', icon: Layers, view: 'studio', path: '/studio/agents', for: 'owner', group: 'below',
    under: [
      studio('agents', 'Agents', Bot),
      studio('tools', 'Tools', Wrench),
      studio('procedures', 'Procedures', Network),
      studio('tree-types', 'Tree Types', GitBranch),
      studio('extensions', 'Extensions', Puzzle),
      studio('models', 'Models', Cpu),
    ],
  },
  { id: 'settings', label: 'Settings', icon: Settings, view: 'settings', path: '/settings', for: 'owner', group: 'below' },
];

export const menuFor = (uses: boolean): readonly MenuEntry[] => MENU.filter((entry) => uses || entry.for === 'everyone');

const ON_THE_BAR = 3;

export const barOf = (entries: readonly MenuEntry[]): readonly MenuEntry[] => entries.slice(0, ON_THE_BAR);

export const moreOf = (entries: readonly MenuEntry[]): readonly MenuEntry[] => entries.slice(ON_THE_BAR);

export const isAt =(link: MenuLink, where: { pathname: string }): boolean =>
  where.pathname === `/${link.id}` || where.pathname.startsWith(`/${link.id}/`);
