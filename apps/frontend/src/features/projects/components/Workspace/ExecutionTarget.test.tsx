import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ExecutionTarget, type TargetedProject } from './ExecutionTarget.js'
import { pickTarget } from '../../../../test/execution-target'
import * as projectsApi from '../../api/projects.js'
import * as localAgentsApi from '../../../machines/api.js'

vi.mock('../../api/projects.js', async (importOriginal) => ({
  ...(await importOriginal<typeof projectsApi>()),
  listProjects: vi.fn(),
  patchProject: vi.fn(),
}))

vi.mock('../../../machines/api.js', async (importOriginal) => ({
  ...(await importOriginal<typeof localAgentsApi>()),
  listLocalAgentDevices: vi.fn(),
}))

const laptop: localAgentsApi.LocalAgentDevice = {
  id: 'dev-1', name: 'My Laptop', rootDir: '/x', createdAt: '2026-01-01T00:00:00Z', online: true, agents: [], manualAgents: [], agentSignIns: {},
}

const project: TargetedProject = { id: 'p1', name: 'demo' }
const onLaptop: TargetedProject = { ...project, executionTarget: { kind: 'local-device', deviceId: 'dev-1' } }

function withLaptop(projects: Awaited<ReturnType<typeof projectsApi.listProjects>>) {
  vi.mocked(projectsApi.listProjects).mockResolvedValue(projects)
  vi.mocked(localAgentsApi.listLocalAgentDevices).mockResolvedValue([laptop])
}

function renderTarget(p: TargetedProject = project) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <ExecutionTarget project={p} />
    </QueryClientProvider>,
  )
}

describe('where a project\'s work runs', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('offers the person\'s machines alongside the sandboxed default, which it shows when no machine is set', async () => {
    withLaptop([project])

    renderTarget()

    expect(await screen.findByRole('option', { name: 'My Laptop' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Execution target' })).toHaveDisplayValue('Sandboxed cluster (default)')
  })

  it('saves the machine picked the way the server has always taken it', async () => {
    withLaptop([project])
    vi.mocked(projectsApi.patchProject).mockResolvedValue({})

    renderTarget()
    await pickTarget('dev-1', 'Sandboxed cluster (default)')

    await waitFor(() => expect(projectsApi.patchProject).toHaveBeenCalledWith('p1', { executionTargetDeviceId: 'dev-1' }))
  })

  it('shows the machine a folder project with no repository works on, and sends it back to the sandboxed default when cleared', async () => {
    withLaptop([onLaptop])
    vi.mocked(projectsApi.patchProject).mockResolvedValue({})

    renderTarget(onLaptop)
    await pickTarget('', 'My Laptop')

    await waitFor(() => expect(projectsApi.patchProject).toHaveBeenCalledWith('p1', { executionTargetDeviceId: '' }))
  })

  it('shows a machine another project already works on as taken, unless that project only holds a subfolder of it', async () => {
    withLaptop([project, { id: 'p2', name: 'other-project', executionTarget: { kind: 'local-device', deviceId: 'dev-1' } }])
    const whole = renderTarget()
    expect(await screen.findByRole('option', { name: /My Laptop — in use by other-project/ })).toBeDisabled()
    whole.unmount()

    withLaptop([project, { id: 'p2', name: 'other-project', executionTarget: { kind: 'local-device', deviceId: 'dev-1', path: 'apps/one' } }])
    renderTarget()
    expect(await screen.findByRole('option', { name: 'My Laptop' })).not.toBeDisabled()
  })

  it('says the Koala could not read the machines rather than offering only the sandboxed cluster, and offers them once it answers again', async () => {
    withLaptop([project])
    vi.mocked(localAgentsApi.listLocalAgentDevices).mockRejectedValueOnce(new Error('Request failed with status code 500'))

    renderTarget()

    const failure = await screen.findByRole('alert')
    expect(failure).toHaveTextContent('Koala could not read its machines: Request failed with status code 500')
    expect(screen.queryByRole('combobox')).toBeNull()
    fireEvent.click(within(failure).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('option', { name: 'My Laptop' })).toBeInTheDocument()
  })

  it('says the Koala could not read the projects rather than offering a machine another project may hold', async () => {
    withLaptop([project])
    vi.mocked(projectsApi.listProjects).mockRejectedValueOnce(new Error('Request failed with status code 502'))

    renderTarget()

    expect(await screen.findByRole('alert')).toHaveTextContent('Koala could not read its projects: Request failed with status code 502')
    expect(screen.queryByRole('combobox')).toBeNull()
  })

  it('says why the server would not take the machine picked', async () => {
    withLaptop([project])
    vi.mocked(projectsApi.patchProject).mockRejectedValue(Object.assign(new Error('Request failed with status code 409'), { response: { status: 409, data: { error: 'My Laptop already runs other-project' } } }))

    renderTarget()
    await pickTarget('dev-1', 'Sandboxed cluster (default)')

    expect(await screen.findByText('My Laptop already runs other-project')).toBeInTheDocument()
  })
})
