import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import ProjectSettings from './index'
import { saysItCouldNotRead } from '../../../../test/read-failed'
import { pickTarget } from '../../../../test/execution-target'
import * as groveApi from '../../api/grove'
import * as projectsApi from '../../api/projects'
import * as peopleApi from '../../api/people'
import * as autoModeApi from '../../../engine/api/auto-mode'
import * as releaseApi from '../../../releases/api/release-settings'
import * as modelsApi from '../../../models/api'
import * as machinesApi from '../../../machines/api'

vi.mock('../../api/grove', async (orig) => ({
  ...(await orig<typeof groveApi>()),
  listTrees: vi.fn(),
  listBranches: vi.fn(async () => []),
  listLeaves: vi.fn(async () => []),
  getTreeModels: vi.fn(async () => [{ agent: 'executor', name: 'Executor', own: { modelId: 'tabby' } }]),
}))
vi.mock('../../api/projects', async (orig) => ({
  ...(await orig<typeof projectsApi>()),
  listProjects: vi.fn(),
  patchProject: vi.fn(async () => ({})),
  turnPoints: vi.fn(async () => undefined),
  getProjectRemoval: vi.fn(async () => ({ project: { id: 'p1', name: 'shop' }, trees: [], apps: [], conversations: [], repositories: [] })),
}))
vi.mock('../../../machines/api', async (orig) => ({
  ...(await orig<typeof machinesApi>()),
  listLocalAgentDevices: vi.fn(async () => [{ id: 'dev-1', name: 'My Laptop', rootDir: '/x', createdAt: '2026-01-01T00:00:00Z', online: true, agents: [], manualAgents: [], agentSignIns: {} }]),
}))
vi.mock('../../api/people', async (orig) => ({
  ...(await orig<typeof peopleApi>()),
  listProjectPeople: vi.fn(),
  getProjectRoles: vi.fn(),
}))
vi.mock('../../../engine/api/auto-mode', async (orig) => ({
  ...(await orig<typeof autoModeApi>()),
  setTreeAutoMode: vi.fn(async () => true),
}))
vi.mock('../../../releases/api/release-settings', async (orig) => ({
  ...(await orig<typeof releaseApi>()),
  getProjectRelease: vi.fn(async () => ({ how: { agent: 'release', app: 'odoo' }, from: 'tree type' })),
  getReleaseOptions: vi.fn(async () => ({ agents: [{ slug: 'release', name: 'Release', needsApp: true }], apps: [{ id: 'odoo', title: 'Odoo' }] })),
}))
vi.mock('../../../releases/components/LiveCustomizations', () => ({ LiveCustomizations: () => <div>live customizations</div> }))
vi.mock('../../../releases/api/client-import', async (orig) => ({
  ...(await orig<typeof import('../../../releases/api/client-import')>()),
  getImport: vi.fn(async () => ({ open: true })),
}))
vi.mock('../../../releases/components/ClientImport', () => ({ ClientImport: () => <div>client import</div> }))
vi.mock('../../../engine/api/mcp', async (orig) => ({
  ...(await orig<typeof import('../../../engine/api/mcp')>()),
  getMcpCatalogue: vi.fn(async () => ({ servers: [], templates: [] })),
}))
vi.mock('../../../models/api', async (orig) => ({
  ...(await orig<typeof modelsApi>()),
  listModels: vi.fn(async () => [{ id: 'tabby', name: 'Tabby', source: 'deployment', kind: 'tabbyapi', model: 'Qwen3.8-27B' }]),
}))

const tree = { id: 't1', name: 'Shop', type: 'odoo-addons', branchCount: 1, updatedAt: 'a', projectIds: ['p1'] }

const renderIt = (props: { treeId?: string; projectId?: string }) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <ProjectSettings {...props} onDeleted={() => undefined} />
  </QueryClientProvider>,
)

describe('a tree\'s settings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(groveApi.listTrees).mockResolvedValue([tree])
    vi.mocked(projectsApi.listProjects).mockResolvedValue([{ id: 'p1', name: 'shop', ownerId: 'u1', giteaOwner: 'acme', giteaRepo: 'shop' }] as never)
  })

  it('lets whoever may change a folder project with no repository pick where its work runs, and saves the pick', async () => {
    vi.mocked(groveApi.listTrees).mockResolvedValue([])
    vi.mocked(projectsApi.listProjects).mockResolvedValue([{ id: 'p1', name: 'notes', ownerId: 'u1', can: ['change'], executionTarget: { kind: 'local-device', deviceId: 'dev-1' } }] as never)
    renderIt({ projectId: 'p1' })
    expect(await screen.findByText('Where its work runs')).toBeInTheDocument()
    await pickTarget('', 'My Laptop')
    await waitFor(() => expect(projectsApi.patchProject).toHaveBeenCalledWith('p1', { executionTargetDeviceId: '' }))
  })

  it('says whether the project counts points and turns them on and off, also with no plan yet', async () => {
    vi.mocked(groveApi.listTrees).mockResolvedValue([])
    vi.mocked(projectsApi.turnPoints).mockImplementation(async (_id, on) => {
      vi.mocked(projectsApi.listProjects).mockResolvedValue([{ id: 'p1', name: 'shop', ownerId: 'u1', can: ['work'], usesPoints: on }] as never)
    })
    vi.mocked(projectsApi.listProjects).mockResolvedValue([{ id: 'p1', name: 'shop', ownerId: 'u1', can: ['work'] }] as never)
    renderIt({ projectId: 'p1' })
    expect(await screen.findByText('Points on stories')).toBeInTheDocument()
    expect(screen.getByText('Off: the board, the backlog and the epics count stories and show no points.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Turn points on' }))
    expect(await screen.findByText('On: each story can carry points, and the board, the backlog and the epics show them and their totals.')).toBeInTheDocument()
    expect(projectsApi.turnPoints).toHaveBeenCalledWith('p1', true)
    vi.mocked(projectsApi.turnPoints).mockRejectedValueOnce(new Error('Request failed with status code 502'))
    fireEvent.click(screen.getByRole('button', { name: 'Turn points off' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Request failed with status code 502')
  })

  it('offers the same pick on a project that has a repository', async () => {
    vi.mocked(groveApi.listTrees).mockResolvedValue([])
    vi.mocked(projectsApi.listProjects).mockResolvedValue([{ id: 'p1', name: 'shop', ownerId: 'u1', can: ['change'], giteaOwner: 'acme', giteaRepo: 'shop' }] as never)
    renderIt({ projectId: 'p1' })
    await pickTarget('dev-1', 'Sandboxed cluster (default)')
    await waitFor(() => expect(projectsApi.patchProject).toHaveBeenCalledWith('p1', { executionTargetDeviceId: 'dev-1' }))
  })

  it('offers no pick of where the work runs to someone who may not change the project, and asks for no machines', async () => {
    vi.mocked(groveApi.listTrees).mockResolvedValue([])
    vi.mocked(projectsApi.listProjects).mockResolvedValue([{ id: 'p1', name: 'shop', ownerId: 'u1', can: ['see', 'ask', 'see-builds'], giteaOwner: 'acme', giteaRepo: 'shop' }] as never)
    renderIt({ projectId: 'p1' })
    expect(await screen.findByText('Releases')).toBeInTheDocument()
    expect(screen.queryByText('Where its work runs')).toBeNull()
    expect(screen.queryByRole('combobox', { name: 'Execution target' })).toBeNull()
    expect(machinesApi.listLocalAgentDevices).not.toHaveBeenCalled()
  })

  it('says a project with no repository has nothing to release, and still offers its MCP servers and deleting it', async () => {
    vi.mocked(groveApi.listTrees).mockResolvedValue([])
    vi.mocked(projectsApi.listProjects).mockResolvedValue([{ id: 'p1', name: 'survey', ownerId: 'u1' }] as never)
    renderIt({ projectId: 'p1' })
    expect(await screen.findByTestId('no-repository')).toHaveTextContent('This project has no repository, so Koala builds and releases nothing for it.')
    expect(screen.getByText('MCP servers')).toBeInTheDocument()
    expect(screen.getByText('Delete the project')).toBeInTheDocument()
    expect(screen.queryByText('Made in the live app')).toBeNull()
    expect(screen.queryByLabelText("How this project's builds are released")).toBeNull()
    expect(releaseApi.getProjectRelease).not.toHaveBeenCalled()
  })

  it('gathers the tree\'s models, auto mode, how its project releases and deleting either, in one place', async () => {
    renderIt({ treeId: 't1' })
    expect(await screen.findByText('Models')).toBeInTheDocument()
    expect(screen.getByText('Auto mode', { selector: 'h2' })).toBeInTheDocument()
    expect(screen.getByText('Releases')).toBeInTheDocument()
    expect(screen.getByText('Made in the live app')).toBeInTheDocument()
    expect(await screen.findByText('Start from a client\'s database')).toBeInTheDocument()
    expect(screen.getByText('Delete the tree')).toBeInTheDocument()
    expect(screen.getByText('Delete the project')).toBeInTheDocument()
    expect(await screen.findByText('Its own: [TabbyAPI] Qwen3.8-27B · Tabby')).toBeInTheDocument()
    expect(await screen.findByLabelText("How this project's builds are released")).toBeInTheDocument()
  })

  it('says the Koala could not read the projects rather than that there is nothing here', async () => {
    vi.mocked(projectsApi.listProjects).mockRejectedValueOnce(new Error('Request failed with status code 500'))
    renderIt({ projectId: 'p1' })
    const failure = await screen.findByRole('alert')
    expect(failure).toHaveTextContent('Koala could not read its projects: Request failed with status code 500')
    expect(screen.queryByText('There is nothing here: it may have been deleted.')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Delete the project')).toBeInTheDocument()
  })

  it('says it could not read the import of a client\'s database rather than leaving it out, and offers it once Koala answers', async () => {
    const importApi = await import('../../../releases/api/client-import')
    vi.mocked(importApi.getImport).mockRejectedValueOnce(new Error('Request failed with status code 502'))
    renderIt({ projectId: 'p1' })
    await saysItCouldNotRead('import of a client\'s database', 'Request failed with status code 502', () => screen.findByText('client import'))
  })

  it('shows only the project\'s settings for a project with no tree', async () => {
    vi.mocked(groveApi.listTrees).mockResolvedValue([])
    renderIt({ projectId: 'p1' })
    expect(await screen.findByText('Releases')).toBeInTheDocument()
    expect(screen.getByText('Delete the project')).toBeInTheDocument()
    expect(screen.queryByText('Models')).toBeNull()
    expect(screen.queryByText('Delete the tree')).toBeNull()
  })

  it('asks the server again for a project the list it holds lacks, as one made in another tab, and shows it', async () => {
    vi.mocked(groveApi.listTrees).mockResolvedValue([])
    vi.mocked(projectsApi.listProjects)
      .mockResolvedValueOnce([{ id: 'p1', name: 'shop', ownerId: 'u1' }] as never)
      .mockResolvedValue([{ id: 'p1', name: 'shop', ownerId: 'u1' }, { id: 'p2', name: 'new shop', ownerId: 'u1' }] as never)
    renderIt({ projectId: 'p2' })
    expect(await screen.findByText('Delete the project')).toBeInTheDocument()
    expect(screen.queryByText('There is nothing here: it may have been deleted.')).toBeNull()
  })

  it('says there is nothing here only once the server, asked again, does not have the project either', async () => {
    vi.mocked(groveApi.listTrees).mockResolvedValue([])
    renderIt({ projectId: 'gone' })
    expect(await screen.findByText('There is nothing here: it may have been deleted.')).toBeInTheDocument()
    expect(vi.mocked(projectsApi.listProjects)).toHaveBeenCalledTimes(2)
  })

  it('asks the server again for a tree the list it holds lacks, and shows it', async () => {
    vi.mocked(groveApi.listTrees).mockResolvedValueOnce([]).mockResolvedValue([tree])
    renderIt({ treeId: 't1' })
    expect(await screen.findByText('Delete the tree')).toBeInTheDocument()
  })

  it('leaves the people and the roles to the project\'s People tab, and asks for neither', async () => {
    vi.mocked(groveApi.listTrees).mockResolvedValue([])
    vi.mocked(projectsApi.listProjects).mockResolvedValue([{ id: 'p1', name: 'shop', ownerId: 'u1', can: ['change', 'invite'] }] as never)
    renderIt({ projectId: 'p1' })
    expect(await screen.findByText('Releases')).toBeInTheDocument()
    expect(screen.queryByText('People')).toBeNull()
    expect(screen.queryByText('Roles', { selector: 'h2' })).toBeNull()
    expect(peopleApi.listProjectPeople).not.toHaveBeenCalled()
    expect(peopleApi.getProjectRoles).not.toHaveBeenCalled()
  })

  it('puts the tree in auto mode, and shows it on once the tree says so', async () => {
    vi.mocked(groveApi.listTrees).mockImplementation(async () => (vi.mocked(autoModeApi.setTreeAutoMode).mock.calls.length ? [{ ...tree, updatedAt: 'b', autoMode: true }] : [tree]))
    renderIt({ treeId: 't1' })

    const box = await screen.findByLabelText('Auto mode')
    await waitFor(() => expect(box).toBeEnabled())
    expect(box).not.toBeChecked()
    fireEvent.click(box)
    await waitFor(() => expect(autoModeApi.setTreeAutoMode).toHaveBeenCalledWith('t1', true))
    await waitFor(() => expect(screen.getByLabelText('Auto mode')).toBeChecked())
  })
})
