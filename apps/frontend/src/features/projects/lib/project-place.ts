export const PROJECT_TABS = [
  { id: 'talk', label: 'Talk' },
  { id: 'board', label: 'Board' },
  { id: 'releases', label: 'Releases' },
  { id: 'files', label: 'Files' },
  { id: 'people', label: 'People' },
  { id: 'settings', label: 'Settings' },
] as const

export type ProjectTab = typeof PROJECT_TABS[number]['id']

const COLLABORATORS: readonly ProjectTab[] = ['talk', 'board', 'files', 'people']

export const tabsFor = (owner: boolean): readonly { id: ProjectTab; label: string }[] =>
  owner ? PROJECT_TABS : PROJECT_TABS.filter((tab) => COLLABORATORS.includes(tab.id))

export const ALONE_TABS: readonly { id: ProjectTab; label: string }[] = [
  { id: 'talk', label: 'Work' },
  { id: 'board', label: 'Board' },
  { id: 'settings', label: 'Settings' },
]

export const GENERAL ='general'

export const storyRoom = (leafId: string): string => `story-${leafId}`
export const epicRoom = (branchId: string): string => `feature-${branchId}`

export type Room = { kind: 'general' } | { kind: 'story'; leafId: string } | { kind: 'feature'; branchId: string } | { kind: 'chat'; id: string }

export function roomOf(room: string | undefined): Room {
  if (!room || room === GENERAL) return { kind: 'general' }
  if (room.startsWith('story-')) return { kind: 'story', leafId: room.slice('story-'.length) }
  if (room.startsWith('feature-')) return { kind: 'feature', branchId: room.slice('feature-'.length) }
  return { kind: 'chat', id: room }
}

export interface ProjectAt {
  id: string
  tab: ProjectTab
  room?: string | undefined
  branchId?: string | undefined
  leafId?: string | undefined
}

export function projectPath(at: ProjectAt): string {
  const base = `/projects/${encodeURIComponent(at.id)}`
  if (at.tab === 'talk') return at.room && at.room !== GENERAL ? `${base}/talk/${encodeURIComponent(at.room)}` : base
  if (at.tab === 'board') return [`${base}/board`, ...(at.branchId ? [at.branchId, ...(at.leafId ? [at.leafId] : [])] : []).map(encodeURIComponent)].join('/')
  return `${base}/${at.tab}`
}

export const projectHash = (at: ProjectAt): string => `#${projectPath(at)}`

export function projectAtFrom(params: { projectId: string; tab?: string | undefined; room?: string | undefined; branchId?: string | undefined; leafId?: string | undefined }): ProjectAt | undefined {
  const { projectId: id, room, branchId, leafId } = params
  if (room) return { id, tab: 'talk', room }
  if (branchId) return { id, tab: 'board', branchId, ...(leafId ? { leafId } : {}) }
  if (params.tab === undefined) return { id, tab: 'talk' }
  const tab = PROJECT_TABS.find((known) => known.id === params.tab)
  return tab ? { id, tab: tab.id } : undefined
}

export const placeIdOfTree = (tree: { id: string; projectIds?: string[] | undefined }): string => tree.projectIds?.[0] ?? tree.id

export function scopeOfPlace(
  id: string,
  trees: readonly { id: string; projectIds?: string[] | undefined }[],
  projects: readonly { id: string }[],
): { treeId: string } | { projectId: string } | undefined {
  if (projects.some((project) => project.id === id)) {
    const plan = trees.find((tree) => tree.projectIds?.includes(id))
    return plan ? { treeId: plan.id } : { projectId: id }
  }
  return trees.some((tree) => tree.id === id) ? { treeId: id } : undefined
}
