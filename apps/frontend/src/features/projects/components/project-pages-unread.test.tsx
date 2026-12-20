import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, fireEvent } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import ProjectReleases from './Releases'
import ProjectFiles from './Files'
import * as groveApi from '../api/grove'
import * as projectsApi from '../api/projects'

vi.mock('../api/grove', async (orig) => ({
  ...(await orig<typeof groveApi>()),
  listTrees: vi.fn(async () => []),
  listBranches: vi.fn(async () => []),
  listLeaves: vi.fn(async () => []),
}))
vi.mock('../api/projects', async (orig) => ({ ...(await orig<typeof projectsApi>()), listProjects: vi.fn() }))
vi.mock('./Workspace/BuildsDeploysPanel', () => ({ BuildsDeploysPanel: ({ project }: { project: { name: string } }) => <div data-testid="builds">{project.name}</div> }))
vi.mock('./ProjectEditor/EditorPane.js', () => ({ EditorPane: () => null }))
vi.mock('../../files', () => ({
  RepositoryFiles: () => <div data-testid="repository-files" />,
  ProjectStoredFiles: () => null,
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
