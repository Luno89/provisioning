export type AgentsTab = 'agents' | 'tools' | 'procedures' | 'project-types' | 'extensions'

export const AGENTS_TABS: readonly { id: AgentsTab; label: string }[] = [
  { id: 'agents', label: 'Agents' },
  { id: 'tools', label: 'Tools' },
  { id: 'procedures', label: 'Procedures' },
  { id: 'project-types', label: 'Project types' },
  { id: 'extensions', label: 'Extensions' },
]

export const AGENTS_ABOUT = 'For when you want to change how Koala works: its agents, the tools they hold, the steps they follow, and the kinds of project they can make.'

const AGENTS = '/agents'

const PLACE_TAB: Record<string, AgentsTab> = {
  agent: 'agents',
  tools: 'tools',
  'mcp-servers': 'tools',
  dependencies: 'tools',
  procedures: 'procedures',
  'project-types': 'project-types',
  extensions: 'extensions',
}

export const agentsTabPath = (tab: AgentsTab): string => (tab === 'agents' ? AGENTS : `${AGENTS}/${tab}`)

export function agentsTabAt(pathname: string): AgentsTab {
  const place = pathname.split('/').filter(Boolean)[1]
  return (place && PLACE_TAB[place]) || 'agents'
}

export const atAgentsTabTop = (pathname: string): boolean => AGENTS_TABS.some((tab) => agentsTabPath(tab.id) === pathname)
