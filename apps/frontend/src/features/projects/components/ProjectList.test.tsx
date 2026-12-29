import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, it, expect, vi } from 'vitest'
import { ProjectList } from './ProjectList.js'
import * as groveApi from '../api/grove.js'
import * as projectsApi from '../api/projects.js'
import * as talkApi from '../api/talk.js'
import * as machinesApi from '../../machines/api.js'
import { useShellStore } from '../../platform'
vi.mock('./Strip/ProjectPulse.js', () => ({ ProjectPulse: ({ treeId, projectId }: { treeId?: string; projectId?: string }) => <span data-testid="project-pulse">{treeId ?? ''}{projectId ?? ''}</span> }))

vi.mock('../api/grove.js', async (importOriginal) => ({
  ...(await importOriginal<typeof groveApi>()),
  listTrees: vi.fn(),
  listBranches: vi.fn(async () => []),
  listLeaves: vi.fn(async () => []),
  getTreeRun: vi.fn(async () => ({ state: 'none' as const })),
}))
vi.mock('./Workspace/useTreeCards', () => ({ useTreeCards: () => ({ plans: [], count: 0, unreads: [] }) }))
vi.mock('../api/projects.js', async (importOriginal) => ({
  ...(await importOriginal<typeof projectsApi>()),
  listProjects: vi.fn(),
}))
vi.mock('../api/talk.js', async (importOriginal) => ({
  ...(await importOriginal<typeof talkApi>()),
  getTalk: vi.fn(async () => ({ projects: [] })),
}))
vi.mock('../../machines/api.js', async (importOriginal) => ({
  ...(await importOriginal<typeof machinesApi>()),
  listLocalAgentDevices: vi.fn(async () => []),
}))

function renderList(handlers: Partial<Parameters<typeof ProjectList>[0]> = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <ProjectList
        onOpen={vi.fn()}
        onNew={vi.fn()}
        {...handlers}
      />
    </QueryClientProvider>,
  )
}

describe('ProjectList', () => {
  it('renders a merged card for a tree with a linked project', async () => {
    vi.mocked(groveApi.listTrees).mockResolvedValue([{ id: 't1', name: 'widget', branchCount: 1, projectIds: ['p1'] } as never])
    vi.mocked(projectsApi.listProjects).mockResolvedValue([{ id: 'p1', name: 'widget', giteaOwner: 'acme', giteaRepo: 'widget' }])

    renderList()

    expect(await screen.findByText('widget')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /widget/ })).toHaveLength(1)
  })

  it('opens a plan\'s project by the project\'s id when its card is clicked', async () => {
    vi.mocked(groveApi.listTrees).mockResolvedValue([{ id: 't1', name: 'widget', branchCount: 1, projectIds: ['p1'] } as never])
    vi.mocked(projectsApi.listProjects).mockResolvedValue([{ id: 'p1', name: 'widget', giteaOwner: 'acme', giteaRepo: 'widget' }])
    const onOpen = vi.fn()

    renderList({ onOpen })
    fireEvent.click(await screen.findByText('widget'))

    expect(onOpen).toHaveBeenCalledWith('p1')
  })

  it('gives a project one row however many plans it has, and lists the plans that have no project apart from the projects', async () => {
    vi.mocked(groveApi.listTrees).mockResolvedValue([
      { id: 't1', name: 'shop', branchCount: 1, projectIds: ['p1'] },
      { id: 't2', name: 'shop returns', branchCount: 1, projectIds: ['p1'] },
      { id: 't3', name: 'which queue', branchCount: 0, projectIds: [] },
    ] as never)
    vi.mocked(projectsApi.listProjects).mockResolvedValue([{ id: 'p1', name: 'shop', giteaOwner: 'acme', giteaRepo: 'shop' }, { id: 'p2', name: 'survey' }])

    renderList()

    const projects = within(await screen.findByRole('region', { name: 'Projects' }))
    expect(projects.getAllByRole('heading', { level: 4 }).map((row) => row.textContent)).toEqual(['shop', 'survey'])
    const alone = within(screen.getByRole('region', { name: 'Work without a project' }))
    expect(alone.getAllByRole('heading', { level: 4 }).map((row) => row.textContent)).toEqual(['which queue'])
    expect(alone.getByText('What you asked Koala for yourself. Only you see it; any of it can be made a project.')).toBeInTheDocument()
  })

  it('lists no work without a project when every plan has one', async () => {
    vi.mocked(groveApi.listTrees).mockResolvedValue([{ id: 't1', name: 'shop', branchCount: 1, projectIds: ['p1'] }] as never)
    vi.mocked(projectsApi.listProjects).mockResolvedValue([{ id: 'p1', name: 'shop' }])
    renderList()
    await screen.findByRole('region', { name: 'Projects' })
    expect(screen.queryByRole('region', { name: 'Work without a project' })).toBeNull()
  })

  it('opens a plan that has no project by the plan\'s own id', async () => {
    vi.mocked(groveApi.listTrees).mockResolvedValue([{ id: 't1', name: 'widget', branchCount: 0, projectIds: [] } as never])
    vi.mocked(projectsApi.listProjects).mockResolvedValue([])
    const onOpen = vi.fn()

    renderList({ onOpen })
    fireEvent.click(await screen.findByText('widget'))

    expect(onOpen).toHaveBeenCalledWith('t1')
  })

  it('opens a project that has no plan by its id', async () => {
    vi.mocked(groveApi.listTrees).mockResolvedValue([])
    vi.mocked(projectsApi.listProjects).mockResolvedValue([{ id: 'p1', name: 'standalone', giteaOwner: 'acme', giteaRepo: 'standalone' }])
    const onOpen = vi.fn()

    renderList({ onOpen })
    fireEvent.click(await screen.findByText('standalone'))

    expect(onOpen).toHaveBeenCalledWith('p1')
  })

  it('shows an empty state with nothing to click when there are no trees or projects', async () => {
    vi.mocked(groveApi.listTrees).mockResolvedValue([])
    vi.mocked(projectsApi.listProjects).mockResolvedValue([])

    renderList()

    await waitFor(() => expect(screen.getByText('No projects yet')).toBeInTheDocument())
  })

  it('says the Koala could not read the projects instead of saying there are none, and lists them once it answers again', async () => {
    vi.mocked(groveApi.listTrees).mockResolvedValue([])
    vi.mocked(projectsApi.listProjects).mockRejectedValueOnce(new Error('Request failed with status code 500'))
      .mockResolvedValue([{ id: 'p1', name: 'standalone', giteaOwner: 'acme', giteaRepo: 'standalone' }])

    renderList()

    const failure = await screen.findByRole('alert')
    expect(failure).toHaveTextContent('Koala could not read its projects: Request failed with status code 500')
    expect(screen.queryByText('No projects yet')).toBeNull()
    fireEvent.click(within(failure).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('standalone')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says the Koala could not read the trees instead of listing the projects as if there were none', async () => {
    vi.mocked(groveApi.listTrees).mockRejectedValueOnce(new Error('Request failed with status code 503'))
    vi.mocked(projectsApi.listProjects).mockResolvedValue([])

    renderList()

    expect(await screen.findByRole('alert')).toHaveTextContent('Koala could not read its trees: Request failed with status code 503')
    expect(screen.queryByText('No projects yet')).toBeNull()
  })

  it('says the Koala could not read the machines to whoever sees them, and still lists the projects', async () => {
    vi.mocked(groveApi.listTrees).mockResolvedValue([])
    vi.mocked(projectsApi.listProjects).mockResolvedValue([{ id: 'p1', name: 'standalone', giteaOwner: 'acme', giteaRepo: 'standalone' }])
    vi.mocked(machinesApi.listLocalAgentDevices).mockRejectedValueOnce(new Error('Request failed with status code 500'))
    useShellStore.getState().setUser({ id: 'ann', email: 'ann@example.com', permissions: { use: true } })

    renderList()

    expect(await screen.findByRole('alert')).toHaveTextContent('Koala could not read its machines: Request failed with status code 500')
    expect(screen.getByText('standalone')).toBeInTheDocument()
  })

  it('says on each project\'s row what was last said in it and how much its person has not read', async () => {
    vi.mocked(groveApi.listTrees).mockResolvedValue([])
    vi.mocked(projectsApi.listProjects).mockResolvedValue([{ id: 'p1', name: 'shop' }, { id: 'p2', name: 'survey' }])
    vi.mocked(talkApi.getTalk).mockResolvedValue({ projects: [
      { id: 'p1', name: 'shop', unread: 2, named: 0, last: { by: 'bo@example.com', said: 'The price changed', at: new Date().toISOString(), room: 'general' }, rooms: [] },
      { id: 'p2', name: 'survey', unread: 0, named: 0, rooms: [] },
    ] })

    renderList()

    const shop = await screen.findByRole('button', { name: /shop.*2 unread/ })
    expect(shop).toHaveTextContent(/bo@example\.com: The price changed · just now/)
    expect(screen.getByRole('button', { name: /survey/ })).not.toHaveAccessibleName(/unread/)
  })

  it('has one New project button', () => {
    vi.mocked(groveApi.listTrees).mockResolvedValue([])
    vi.mocked(projectsApi.listProjects).mockResolvedValue([])
    const onNew = vi.fn()

    renderList({ onNew })
    fireEvent.click(screen.getByRole('button', { name: 'New project' }))

    expect(onNew).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('New Tree')).toBeNull()
  })

  it('offers to make nothing to someone who may only work on the projects listed', () => {
    vi.mocked(groveApi.listTrees).mockResolvedValue([])
    vi.mocked(projectsApi.listProjects).mockResolvedValue([])
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={qc}><ProjectList onOpen={vi.fn()} /></QueryClientProvider>)
    expect(screen.queryByRole('button', { name: 'New project' })).toBeNull()
  })
})
