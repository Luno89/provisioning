import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import ProjectReleases from './Releases'
import ProjectFiles from './Files'
import ProjectList from './ProjectList'
import * as groveApi from '../api/grove'
import * as projectsApi from '../api/projects'
import * as designsApi from '../api/designs'
import * as machinesApi from '../../machines/api'

vi.mock('../../machines/api', async (orig) => ({ ...(await orig<typeof machinesApi>()), listLocalAgentDevices: vi.fn(async () => []) }))

vi.mock('../api/grove', async (orig) => ({
  ...(await orig<typeof groveApi>()),
  listTrees: vi.fn(async () => []),
  listBranches: vi.fn(async () => []),
  listLeaves: vi.fn(async () => []),
}))
vi.mock('../api/projects', async (orig) => ({ ...(await orig<typeof projectsApi>()), listProjects: vi.fn() }))
vi.mock('../api/designs', async (orig) => ({ ...(await orig<typeof designsApi>()), getDesigns: vi.fn(async () => []) }))
vi.mock('./Workspace/BuildsDeploysPanel', () => ({ BuildsDeploysPanel: ({ project }: { project: { name: string } }) => <div data-testid="builds">{project.name}</div> }))
vi.mock('./ProjectEditor/EditorPane.js', () => ({ EditorPane: () => null }))
vi.mock('../../files', () => ({
  RepositoryFiles: () => <div data-testid="repository-files" />,
  ProjectStoredFiles: () => <div data-testid="stored-files" />,
  StoredFilePreview: () => null,
}))

const shop = { id: 'p1', name: 'Shop', giteaOwner: 'o', giteaRepo: 'r', can: ['see-builds'] }

const renderIt = (page: React.ReactNode) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{page}</QueryClientProvider>,
)

beforeEach(() => {
  vi.mocked(projectsApi.listProjects).mockReset()
  vi.mocked(projectsApi.listProjects).mockRejectedValueOnce(new Error('Request failed with status code 500')).mockResolvedValue([shop] as never)
})

describe('a project\'s pages when the Koala cannot read its projects', () => {
  it('releases say so rather than that the work builds no app, and show its builds once it answers again', async () => {
    renderIt(<ProjectReleases projectId="p1" />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Koala could not read its projects: Request failed with status code 500')
    expect(screen.queryByTestId('no-releases')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByTestId('builds')).toHaveTextContent('Shop')
  })

  it('files say so rather than that the work has no repository, and show its files once it answers again', async () => {
    renderIt(<ProjectFiles projectId="p1" />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Koala could not read its projects: Request failed with status code 500')
    expect(screen.queryByTestId('no-files')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByTestId('project-files')).toBeInTheDocument()
  })
})

describe('a project that has no repository', () => {
  beforeEach(() => {
    vi.mocked(projectsApi.listProjects).mockReset()
    vi.mocked(projectsApi.listProjects).mockResolvedValue([{ id: 'p1', name: 'Survey', can: ['see-builds'] }] as never)
  })

  it('says so on Files and asks for no repository files, and still lists the files people added', async () => {
    renderIt(<ProjectFiles projectId="p1" />)
    expect(await screen.findByTestId('no-repository')).toHaveTextContent('This project has no repository. The files people add to it are listed below.')
    expect(screen.queryByTestId('repository-files')).toBeNull()
    expect(screen.getByTestId('stored-files')).toBeInTheDocument()
  })

  it('lists the mockups Koala made on Files', async () => {
    const at = '2026-12-28T09:33:00Z'
    vi.mocked(designsApi.getDesigns).mockResolvedValueOnce([{ id: 'd1', title: 'Portal', conversationId: 'c1', room: 'c1', roomTitle: 'Portal talk', stands: 'waiting', createdAt: at, updatedAt: at, options: [{ id: 'o1', name: 'Green', versions: [{ number: 1, by: 'Koala', at, pages: ['Sign in'] }] }] }])
    renderIt(<ProjectFiles projectId="p1" />)
    expect(await screen.findByRole('list', { name: 'Mockups Koala made' })).toHaveTextContent('Portal, Green')
  })

  it('says so on Releases in place of its builds', async () => {
    renderIt(<ProjectReleases projectId="p1" />)
    expect(await screen.findByTestId('no-repository')).toHaveTextContent('This project has no repository, so Koala builds and releases nothing for it.')
    expect(screen.queryByTestId('builds')).toBeNull()
  })

  it('reads the files of a project that works in a folder on a machine, which has no repository either', async () => {
    vi.mocked(projectsApi.listProjects).mockResolvedValue([{ id: 'p1', name: 'Notes', executionTarget: { kind: 'local-device', deviceId: 'd1' } }] as never)
    renderIt(<ProjectFiles projectId="p1" />)
    expect(await screen.findByTestId('repository-files')).toBeInTheDocument()
    expect(screen.queryByTestId('no-repository')).toBeNull()
  })
})

describe('a project\'s pages when what they last read could not be refreshed', () => {
  const heldBefore = (page: React.ReactNode) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    for (const [key, held] of [[groveApi.groveKeys.trees(), []], [groveApi.groveKeys.branches(), []], [groveApi.groveKeys.leaves(), []], [projectsApi.projectKeys.list(), [shop]]] as const) client.setQueryData(key, held, { updatedAt: new Date(2026, 0, 5, 9, 30).getTime() })
    return render(<QueryClientProvider client={client}>{page}</QueryClientProvider>)
  }
  const since = new Date(2026, 0, 5, 9, 30).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

  it.each([
    ['its builds', <ProjectReleases projectId="p1" />, () => screen.getByTestId('builds')],
    ['its files', <ProjectFiles projectId="p1" />, () => screen.getByTestId('project-files')],
    ['the project in the list', <ProjectList onOpen={() => undefined} />, () => screen.getByRole('button', { name: /Shop/ })],
  ] as const)('keep showing %s and say since when, until it answers again', async (_what, page, shown) => {
    heldBefore(page)
    const notice = await screen.findByText(`Koala has not been able to refresh its projects since ${since}, so what is shown may be out of date: Request failed with status code 500`)
    expect(shown()).toBeInTheDocument()
    fireEvent.click(within(notice.closest('[role="alert"]') as HTMLElement).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(screen.queryByText(/refresh its projects/)).toBeNull())
    expect(shown()).toBeInTheDocument()
  })
})
