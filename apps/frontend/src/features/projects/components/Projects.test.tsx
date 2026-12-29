import { render, screen, fireEvent } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { Projects } from './Projects.js'
import * as projectsApi from '../api/projects.js'
import { useShellStore } from '../../platform'
import { useDeletionsStore } from '../stores/deletions.js'

vi.mock('../../platform/stores/socket', () => import('../../../test/socket-events'))

vi.mock('./ProjectList.js', () => ({
  ProjectList: ({ onOpen, onNew }: { onOpen: (id: string) => void; onNew?: () => void }) => (
    <div data-testid="project-list">
      <button onClick={() => onOpen('proj-1')}>open-proj-1</button>
      {onNew && <button onClick={onNew}>new-project</button>}
    </div>
  ),
}))

vi.mock('../api/projects.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/projects.js')>()),
  listDeletedProjects: vi.fn().mockResolvedValue([{ id: 'proj-9', name: 'old shop', deletedAt: '2026-11-21T10:00:00Z', keptUntil: '2027-02-19T10:00:00Z' }]),
  restoreProject: vi.fn().mockResolvedValue({ name: 'old shop', renamed: false, secrets: ['STRIPE_KEY'] }),
  getProjectRemoval: vi.fn().mockResolvedValue({ name: 'shop', trees: [], keptConversations: 0, builds: 0, apps: [], deletion: { startedAt: '2026-11-21T10:00:00Z', requestedBy: 'bo', mode: 'archive', phase: 'deleting' } }),
}))

const onOpen = vi.fn<(id: string) => void>()
const onNew = vi.fn()

function renderProjects() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <Projects onOpen={onOpen} onNew={onNew} />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  onOpen.mockClear()
  onNew.mockClear()
  vi.mocked(projectsApi.listDeletedProjects).mockClear()
  useDeletionsStore.setState({ followed: [], restored: {} })
  useShellStore.getState().setUser({ id: 'ann', email: 'ann@example.com', permissions: { use: true } })
})

afterEach(() => {
  useShellStore.getState().setUser(null)
})

describe('the list of projects', () => {
  it('opens the project the person picks, at its own address', () => {
    renderProjects()
    fireEvent.click(screen.getByRole('button', { name: 'open-proj-1' }))
    expect(onOpen).toHaveBeenLastCalledWith('proj-1')
  })

  it('has one way to make a project, which leads to the New project page', () => {
    renderProjects()
    fireEvent.click(screen.getByRole('button', { name: 'new-project' }))
    expect(onNew).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('keeps showing a deletion under way above the list', async () => {
    useDeletionsStore.getState().follow({ projectId: 'proj-1', name: 'shop', mode: 'archive' })
    renderProjects()
    expect(screen.getByTestId('project-list')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Deleting shop' })).toBeInTheDocument()
    expect(await screen.findByText('Deleting')).toBeInTheDocument()
  })

  it('lists the deleted projects under the projects, and opens one once it is restored', async () => {
    renderProjects()
    const deleted = await screen.findByRole('region', { name: 'Deleted projects' })
    expect(deleted).toHaveTextContent('old shop')
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }))
    await vi.waitFor(() => expect(onOpen).toHaveBeenLastCalledWith('proj-9'))
  })

  it('lists them for someone the owner invited without offering to make one or showing deleted ones', () => {
    useShellStore.getState().setUser({ id: 'cy', email: 'cy@example.com', permissions: { use: false } })
    renderProjects()
    expect(screen.getByTestId('project-list')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'new-project' })).toBeNull()
    expect(projectsApi.listDeletedProjects).not.toHaveBeenCalled()
  })
})
