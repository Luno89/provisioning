import { render, screen, fireEvent, act } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { Projects } from './Projects.js'
import * as groveApi from '../api/grove.js'
import * as projectsApi from '../api/projects.js'
import { useShellStore } from '../../platform'
import { useDeletionsStore } from '../stores/deletions.js'

vi.mock('../../platform/stores/socket', () => import('../../../test/socket-events'))

vi.mock('../api/grove.js', async (importOriginal) => ({
  ...(await importOriginal<typeof groveApi>()),
  listBranches: vi.fn().mockResolvedValue([]),
}))

vi.mock('./ProjectList.js', () => ({
  ProjectList: ({ onOpenTree, onOpenProject, making }: { onOpenTree: (id: string) => void; onOpenProject: (id: string) => void; making?: { onNewTree: () => void; onNewProject: () => void } }) => (
    <div data-testid="project-list">
      <button onClick={() => onOpenTree('tree-1')}>open-tree-1</button>
      <button onClick={() => onOpenProject('proj-1')}>open-proj-1</button>
      {making && <button onClick={making.onNewTree}>new-tree</button>}
      {making && <button onClick={making.onNewProject}>new-project</button>}
    </div>
  ),
}))

vi.mock('./NewTreeDialog.js', () => ({
  default: ({ onClose, onCreated }: { onClose: () => void; onCreated: (id?: string) => void }) => (
    <div role="dialog" aria-label="New tree">
      <button type="button" onClick={() => onCreated('tree-7')}>plant-tree-7</button>
      <button type="button" onClick={onClose}>close-tree</button>
    </div>
  ),
}))

vi.mock('./NewProjectDialog.js', () => ({
  NewProjectDialog: ({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) => (
    <div role="dialog" aria-label="New project">
      <button type="button" onClick={() => onCreated('proj-7')}>register-proj-7</button>
      <button type="button" onClick={onClose}>close-project</button>
    </div>
  ),
}))

vi.mock('./Files/index.js', () => ({
  default: ({ treeId, projectId }: { treeId?: string; projectId?: string }) => (
    <div data-testid="workspace">
      Files for {treeId ? `tree:${treeId}` : `project:${projectId}`}
    </div>
  ),
}))

vi.mock('./Releases/index.js', () => ({
  default: ({ treeId, projectId }: { treeId?: string; projectId?: string }) => (
    <div data-testid="releases">Releases for {treeId ? `tree:${treeId}` : `project:${projectId}`}</div>
  ),
}))

vi.mock('./Strip/ProjectStrip.js', () => ({
  default: ({ treeId, projectId, channel }: { treeId?: string; projectId?: string; channel?: { open: boolean; onToggle: () => void } }) => (
    <div data-testid="strip">
      Strip for {treeId ? `tree:${treeId}` : `project:${projectId}`}
      {channel && <button type="button" onClick={channel.onToggle}>{channel.open ? 'Hide the channel' : 'Channel'}</button>}
    </div>
  ),
}))

vi.mock('./Settings/index.js', () => ({
  default: ({ treeId, projectId, onDeleted }: { treeId?: string; projectId?: string; onDeleted: () => void }) => (
    <div data-testid="settings">
      Settings for {treeId ? `tree:${treeId}` : `project:${projectId}`}
      <button type="button" onClick={() => { useDeletionsStore.getState().follow({ projectId: projectId ?? '', name: 'shop', mode: 'archive' }); onDeleted() }}>delete-it</button>
    </div>
  ),
}))

vi.mock('../api/projects.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/projects.js')>()),
  listDeletedProjects: vi.fn().mockResolvedValue([{ id: 'proj-9', name: 'old shop', deletedAt: '2026-11-21T10:00:00Z', keptUntil: '2027-02-19T10:00:00Z' }]),
  restoreProject: vi.fn().mockResolvedValue({ name: 'old shop', renamed: false, secrets: ['STRIPE_KEY'] }),
  getProjectRemoval: vi.fn().mockResolvedValue({ name: 'shop', trees: [], keptConversations: 0, builds: 0, apps: [], deletion: { startedAt: '2026-11-21T10:00:00Z', requestedBy: 'bo', mode: 'archive', phase: 'deleting' } }),
}))

vi.mock('./Board/index.js', () => ({
  default: ({ treeId, projectId, initialBranchId, initialLeafId, chatOpen }: { treeId?: string; projectId?: string; initialBranchId?: string; initialLeafId?: string; chatOpen?: boolean }) => (
    <div data-testid="board">
      Board for {treeId ? `tree:${treeId}` : `project:${projectId}`}{initialBranchId ? ` in ${initialBranchId}` : ''}{initialLeafId ? ` at ${initialLeafId}` : ''}{chatOpen === false ? ' without its chat' : ''}
    </div>
  ),
}))

beforeEach(() => {
  useShellStore.getState().setUser({ id: 'ann', email: 'ann@example.com', permissions: { use: true } })
})

afterEach(() => {
  window.location.hash = ''
  useShellStore.getState().setUser(null)
})

describe('a collaborator on a project', () => {
  beforeEach(() => {
    useShellStore.getState().setUser({ id: 'cy', email: 'cy@example.com', permissions: { use: false } })
  })

  it('sees its board and files, and none of the owner\'s releases, settings, new projects or deleted ones', async () => {
    window.location.hash = '#/projects/tree/tree-1'
    const { unmount } = renderProjects()
    expect(await screen.findByText('Board for tree:tree-1')).toBeInTheDocument()
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Board', 'Files'])
    unmount()

    expect(screen.queryByRole('status')).toBeNull()

    for (const [page, said] of [['settings', 'Settings'], ['releases', 'Releases']] as const) {
      window.location.hash = `#/projects/tree/tree-1/${page}`
      const shown = renderProjects()
      expect(await screen.findByText('Board for tree:tree-1')).toBeInTheDocument()
      expect(screen.queryByTestId(page)).toBeNull()
      expect(screen.getByRole('status')).toHaveTextContent(`${said} are only for this project's owner; here are its board and files.`)
      shown.unmount()
    }
  })

  it('lists the projects without offering to make one or showing deleted ones', async () => {
    window.location.hash = '#/projects'
    renderProjects()
    expect(screen.getByTestId('project-list')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'new-project' })).toBeNull()
    expect(projectsApi.listDeletedProjects).not.toHaveBeenCalled()
  })
})

function renderProjects() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <Projects clusters={[]} />
    </QueryClientProvider>,
  )
}

describe('Projects component routing and hash synchronization', () => {
  it('renders ProjectList when there is no hash or hash is #/projects', () => {
    window.location.hash = '#/projects'
    renderProjects()
    expect(screen.getByTestId('project-list')).toBeInTheDocument()
    expect(screen.queryByTestId('workspace')).not.toBeInTheDocument()
  })

  it('opens a tree on its board, and its files under /files', async () => {
    window.location.hash = '#/projects/tree/tree-1'
    renderProjects()
    expect(await screen.findByText('Board for tree:tree-1')).toBeInTheDocument()
    expect(screen.queryByTestId('workspace')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: 'Files' }))
    expect(window.location.hash).toBe('#/projects/tree/tree-1/files')
    expect(await screen.findByText('Files for tree:tree-1')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: 'Board' }))
    expect(window.location.hash).toBe('#/projects/tree/tree-1')
    expect(await screen.findByText('Board for tree:tree-1')).toBeInTheDocument()
  })

  it('shows what is going on across every tab, opens releases under /releases, and remembers the chat panel closed', async () => {
    localStorage.removeItem('project-chat-closed')
    window.location.hash = '#/projects/tree/tree-1'
    const { unmount } = renderProjects()
    expect(await screen.findByText('Strip for tree:tree-1')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Hide the channel' }))
    expect(await screen.findByText('Board for tree:tree-1 without its chat')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: 'Releases' }))
    expect(window.location.hash).toBe('#/projects/tree/tree-1/releases')
    expect(await screen.findByText('Releases for tree:tree-1')).toBeInTheDocument()
    expect(screen.getByText('Strip for tree:tree-1')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /channel/i })).toBeNull()
    unmount()

    window.location.hash = '#/projects/tree/tree-1'
    renderProjects()
    expect(await screen.findByText('Board for tree:tree-1 without its chat')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Channel' }))
    expect(await screen.findByText('Board for tree:tree-1')).toBeInTheDocument()
  })

  it('opens a tree\'s settings under /settings, and a project\'s straight from its address', async () => {
    window.location.hash = '#/projects/tree/tree-1'
    const { unmount } = renderProjects()
    fireEvent.click(await screen.findByRole('tab', { name: 'Settings' }))
    expect(window.location.hash).toBe('#/projects/tree/tree-1/settings')
    expect(await screen.findByText('Settings for tree:tree-1')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Settings' })).toHaveAttribute('aria-selected', 'true')
    unmount()
    window.location.hash = '#/projects/project/p1/settings'
    renderProjects()
    expect(await screen.findByText('Settings for project:p1')).toBeInTheDocument()
  })

  it('opens a project\'s files straight from its address, and a story on the board from a link to it', async () => {
    window.location.hash = '#/projects/project/p1/files'
    const { unmount } = renderProjects()
    expect(await screen.findByText('Files for project:p1')).toBeInTheDocument()
    unmount()
    window.location.hash = '#/projects/tree/tree-1/branch-1/leaf-1'
    renderProjects()
    expect(await screen.findByText('Board for tree:tree-1 in branch-1 at leaf-1')).toBeInTheDocument()
  })

  it('opens a feature on the board from a link to it', async () => {
    window.location.hash = '#/projects/tree/tree-1/branch-1'
    renderProjects()
    expect(await screen.findByText('Board for tree:tree-1 in branch-1')).toBeInTheDocument()
  })

  it('refreshes the workspace when the hash changes to another tree via hashchange event', async () => {
    window.location.hash = '#/projects/tree/tree-1'
    renderProjects()

    expect(await screen.findByText('Board for tree:tree-1')).toBeInTheDocument()

    act(() => {
      window.location.hash = '#/projects/tree/tree-2'
      window.dispatchEvent(new HashChangeEvent('hashchange'))
    })

    expect(await screen.findByText('Board for tree:tree-2')).toBeInTheDocument()
    expect(screen.queryByText('Board for tree:tree-1')).not.toBeInTheDocument()
  })

  it('returns to ProjectList when Back to Projects is clicked', async () => {
    window.location.hash = '#/projects/tree/tree-1'
    renderProjects()

    expect(await screen.findByText('Board for tree:tree-1')).toBeInTheDocument()

    fireEvent.click(screen.getByText('Back to Projects'))

    expect(window.location.hash).toBe('#/projects')
    expect(await screen.findByTestId('project-list')).toBeInTheDocument()
  })

  it('opens the new tree dialog from the list, and the tree it planted once made', async () => {
    window.location.hash = '#/projects'
    renderProjects()

    fireEvent.click(screen.getByText('new-tree'))
    fireEvent.click(screen.getByText('plant-tree-7'))

    expect(screen.queryByRole('dialog', { name: 'New tree' })).toBeNull()
    expect(window.location.hash).toBe('#/projects/tree/tree-7')
  })

  it('opens the new project dialog from the list, and closes it when the person closes it', () => {
    window.location.hash = '#/projects'
    renderProjects()

    fireEvent.click(screen.getByText('new-project'))
    expect(screen.getByRole('dialog', { name: 'New project' })).toBeInTheDocument()
    fireEvent.click(screen.getByText('close-project'))

    expect(screen.queryByRole('dialog', { name: 'New project' })).toBeNull()
    expect(window.location.hash).toBe('#/projects')
  })

  it('navigates to workspace when ProjectList triggers openTree', async () => {
    window.location.hash = '#/projects'
    renderProjects()

    expect(screen.getByTestId('project-list')).toBeInTheDocument()
    fireEvent.click(screen.getByText('open-tree-1'))

    expect(window.location.hash).toBe('#/projects/tree/tree-1')
    expect(await screen.findByText('Board for tree:tree-1')).toBeInTheDocument()
  })

  it('goes back to the projects once a project is being deleted, and keeps showing its deletion there', async () => {
    useDeletionsStore.setState({ followed: [] })
    window.location.hash = '#/projects/project/proj-1/settings'
    renderProjects()
    fireEvent.click(await screen.findByRole('button', { name: 'delete-it' }))
    expect(await screen.findByTestId('project-list')).toBeInTheDocument()
    expect(screen.queryByTestId('settings')).not.toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Deleting shop' })).toBeInTheDocument()
    expect(await screen.findByText('Deleting')).toBeInTheDocument()
  })

  it('lists the deleted projects under the projects, and opens one restored on a page that says what did not come back', async () => {
    useDeletionsStore.setState({ followed: [], restored: {} })
    window.location.hash = '#/projects'
    renderProjects()
    const deleted = await screen.findByRole('region', { name: 'Deleted projects' })
    expect(deleted).toHaveTextContent('old shop')
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }))
    expect(await screen.findByText('Board for project:proj-9')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Enter its secrets again: STRIPE_KEY')
  })
})
