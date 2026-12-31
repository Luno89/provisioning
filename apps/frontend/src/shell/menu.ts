import type { ComponentType } from 'react';
import { Bot, Cpu, Home, LayoutGrid, MessageSquare, Monitor, Settings, Trees } from 'lucide-react';
import type { ViewName } from '../features/platform';

export type MenuIcon = ComponentType<{ size?: number; className?: string }>;

export interface MenuLink {
  id: string;
  label: string;
  icon: MenuIcon;
  view: ViewName;
  path: string;
  beneath?: readonly string[];
}

export interface MenuEntry extends MenuLink {
  for: 'everyone' | 'owner';
  group: 'main' | 'below';
}

export const MENU: readonly MenuEntry[] = [
  { id: 'home', label: 'Home', icon: Home, view: 'home', path: '/home', beneath: ['activity'], for: 'owner', group: 'main' },
  { id: 'projects', label: 'Projects', icon: Trees, view: 'projects', path: '/projects', for: 'everyone', group: 'main' },
  { id: 'chat', label: 'Chat', icon: MessageSquare, view: 'chat', path: '/chat', for: 'owner', group: 'main' },
  { id: 'apps', label: 'Apps', icon: LayoutGrid, view: 'apps', path: '/apps', for: 'owner', group: 'main' },
  { id: 'models', label: 'Models', icon: Cpu, view: 'models', path: '/models', for: 'owner', group: 'main' },
  { id: 'machines', label: 'Machines', icon: Monitor, view: 'machines', path: '/machines', for: 'owner', group: 'main' },
  { id: 'agents', label: 'Agents', icon: Bot, view: 'agents', path: '/agents', for: 'owner', group: 'below' },
  { id: 'settings', label: 'Settings', icon: Settings, view: 'settings', path: '/settings', for: 'owner', group: 'below' },
];

export const menuFor = (uses: boolean): readonly MenuEntry[] => MENU.filter((entry) => uses || entry.for === 'everyone');

const ON_THE_BAR = 4;

export const barOf = (entries: readonly MenuEntry[]): readonly MenuEntry[] => entries.slice(0, ON_THE_BAR);

export const moreOf = (entries: readonly MenuEntry[]): readonly MenuEntry[] => entries.slice(ON_THE_BAR);

export const isAt = (link: MenuLink, where: { pathname: string }): boolean =>
  [link.id, ...(link.beneath ?? [])].some((place) => where.pathname === `/${place}` || where.pathname.startsWith(`/${place}/`));
