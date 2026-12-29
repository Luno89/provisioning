import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { api } from '../../../../api/client'
import { BuildsDeploysPanel, type LinkedProject } from './BuildsDeploysPanel.js'
import type { PipelineRun } from '../PipelineRunRow.js'
import * as projectsApi from '../../api/projects.js'
import * as localAgentsApi from '../../../machines/api.js'

vi.mock('../../api/projects.js', async (importOriginal) => ({
  ...(await importOriginal<typeof projectsApi>()),
  listProjectRuns: vi.fn(),
  listProjects: vi.fn(),
  patchProject: vi.fn(),
}))

vi.mock('../../../releases/api/releases.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../releases/api/releases.js')>()),
  listReleases: vi.fn(async () => ({ releases: [], addresses: {} })),
}))

vi.mock('../../../machines/api.js', async (importOriginal) => ({
  ...(await importOriginal<typeof localAgentsApi>()),
  listLocalAgentDevices: vi.fn(),
}))

const project: LinkedProject = {
  id: 'p1', name: 'demo', giteaOwner: 'acme', giteaRepo: 'demo',
}

function renderPanel(p: LinkedProject = project) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <BuildsDeploysPanel project={p} />
    </QueryClientProvider>,
  )
}

describe('BuildsDeploysPanel — what it reads', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('leaves where the work runs to the project\'s Settings, and asks for neither the machines nor the other projects', async () => {
    vi.mocked(projectsApi.listProjectRuns).mockResolvedValue([])

    renderPanel()

    expect(await screen.findByText('acme/demo')).toBeInTheDocument()
    await waitFor(() => expect(projectsApi.listProjectRuns).toHaveBeenCalled())
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(screen.queryByText('Execution target')).toBeNull()
    expect(localAgentsApi.listLocalAgentDevices).not.toHaveBeenCalled()
    expect(projectsApi.listProjects).not.toHaveBeenCalled()
  })

  it('says the Koala could not read the builds rather than showing none', async () => {
    vi.mocked(projectsApi.listProjectRuns).mockRejectedValueOnce(new Error('Request failed with status code 503'))

    renderPanel()

    expect(await screen.findByRole('alert')).toHaveTextContent('Koala could not read its builds: Request failed with status code 503')
  })
})

describe('BuildsDeploysPanel — a build Koala refused or that failed', () => {
  const run = (over: Partial<PipelineRun>): PipelineRun => ({ id: 'r1', projectId: 'p1', commitSha: 'abc1234', ref: 'main', status: 'queued', startedAt: '2026-12-01T10:00:00Z', can: ['build'], ...over })
  const refused = run({ refused: { why: 'the builder is not set up', at: '2026-12-01T10:00:01Z' } })

  beforeEach(() => { vi.clearAllMocks() })
  afterEach(() => { vi.restoreAllMocks() })

  it('asks for a refused build again and shows the build as Koala now has it', async () => {
    vi.mocked(projectsApi.listProjectRuns).mockResolvedValueOnce([refused]).mockResolvedValue([run({})])
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: {} })
    renderPanel()
    const said = await screen.findByTestId('build-refused')
    expect(said).toHaveTextContent('This build was refused: the builder is not set up. Withdraw it, or ask again once that is put right.')
    fireEvent.click(within(said).getByRole('button', { name: 'Ask again' }))
    await waitFor(() => expect(screen.queryByTestId('build-refused')).toBeNull())
    expect(post).toHaveBeenCalledWith('/projects/p1/runs/r1/ask')
  })

  it('withdraws a refused build', async () => {
    vi.mocked(projectsApi.listProjectRuns).mockResolvedValueOnce([refused]).mockResolvedValue([])
    const remove = vi.spyOn(api, 'delete').mockResolvedValue({ data: {} })
    renderPanel()
    fireEvent.click(within(await screen.findByTestId('build-refused')).getByRole('button', { name: 'Withdraw it' }))
    await waitFor(() => expect(screen.queryByTestId('build-refused')).toBeNull())
    expect(remove).toHaveBeenCalledWith('/projects/p1/runs/r1/ask')
  })

  it('builds the latest failed build again', async () => {
    vi.mocked(projectsApi.listProjectRuns).mockResolvedValue([run({ status: 'failed', errorMessage: 'npm ci failed' })])
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: {} })
    renderPanel()
    fireEvent.click(await screen.findByTestId('build-again'))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/projects/p1/runs/r1/ask'))
  })

  it('offers nothing to someone who may not build the project', async () => {
    vi.mocked(projectsApi.listProjectRuns).mockResolvedValue([{ ...refused, can: [] }])
    renderPanel()
    expect(await screen.findByTestId('build-refused')).not.toHaveTextContent('Ask again')
    expect(screen.queryByRole('button', { name: 'Withdraw it' })).toBeNull()
  })

  it('says why Koala would not take the build again', async () => {
    vi.mocked(projectsApi.listProjectRuns).mockResolvedValue([refused])
    vi.spyOn(api, 'post').mockRejectedValue(Object.assign(new Error('Request failed with status code 409'), { response: { status: 409, data: { error: 'that build has nothing refused to ask again' } } }))
    renderPanel()
    fireEvent.click(within(await screen.findByTestId('build-refused')).getByRole('button', { name: 'Ask again' }))
    expect(await screen.findByText('that build has nothing refused to ask again')).toBeInTheDocument()
  })
})
