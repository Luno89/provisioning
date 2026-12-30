import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as infrastructureApi from '../../infrastructure/api/infrastructure'
import type { InfrastructureOverview } from '../../infrastructure/api/infrastructure'
import type { Cluster } from '../../infrastructure'
import type { ClusterRow } from '../../monitoring'
import { useShellStore } from '../../platform/stores/shell'
import * as machinesApi from '../api'
import { machine } from '../testing/machine'
import { MachinesPage } from './MachinesPage'

vi.mock('../../platform/stores/socket', () => import('../../../test/socket-events'))

vi.mock('../../infrastructure/api/infrastructure', async (orig) => (await import('../../../test/mocked-module')).withMocked(orig<typeof infrastructureApi>, 'getInfrastructure'))

vi.mock('../api', async (orig) => (await import('../../../test/mocked-module')).withMocked(orig<typeof machinesApi>, 'listLocalAgentDevices'))

const study = machine({ id: 'study', name: 'study', os: 'linux' })
const edge = machine({ id: 'edge', name: 'edge', online: false, lastSeenAt: '2026-01-01T00:00:00Z' })

const clusters = [
  { id: 'c-study', name: 'study', machineId: 'study', status: 'healthy' },
  { id: 'c-edge', name: 'edge', machineId: 'edge', status: 'stopped' },
] as Cluster[]

const measured: ClusterRow = {
  id: 'c-study', name: 'study', state: 'warning', reasons: ['the disk is 95% full'],
  numbers: { nodes: 1, cpuShare: 0.3, memoryShare: 0.5, diskShare: 0.95 },
  history: { days: 10, kept: 10, applied: true, can: ['change'] }, apps: 2, own: true,
}

const overview = (rows: ClusterRow[] = [measured]) => ({ monitoring: { clusters: rows, apps: [] } }) as unknown as InfrastructureOverview

const show = (devices: unknown[] = [edge, study], given: Cluster[] = clusters) => {
  vi.mocked(machinesApi.listLocalAgentDevices).mockResolvedValue(devices as never)
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MachinesPage clusters={given} />
    </QueryClientProvider>,
  )
}

const cards = async (first: string) => {
  await waitFor(() => expect(screen.getAllByTestId('machine-card')[0]).toHaveTextContent(first))
  return screen.getAllByTestId('machine-card')
}

describe('the Machines page', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useShellStore.setState({ user: null })
    vi.mocked(infrastructureApi.getInfrastructure).mockResolvedValue(overview())
  })

  it('is a page of its own, with the way to add a machine at its top', () => {
    show()
    expect(screen.getByRole('heading', { level: 1, name: 'Machines' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Add a machine' })).toHaveAttribute('href', '#/machines/add')
  })

  it('shows a card for every machine, the one Koala runs on first, each opening its own page, and offers no way to remove one from the list', async () => {
    show()
    const [first, second] = await cards('study')
    await waitFor(() => expect(first).toHaveTextContent('This Koala runs here'))
    expect(within(first!).getByRole('link', { name: 'study' })).toHaveAttribute('href', '#/machines/study')
    expect(within(first!).getByRole('link', { name: 'Open study' })).toHaveAttribute('href', '#/machines/study')
    expect(within(second!).getByRole('link', { name: 'Open edge' })).toHaveAttribute('href', '#/machines/edge')
    expect(second).not.toHaveTextContent('This Koala runs here')
    expect(screen.queryByRole('button', { name: /Remove|Destroy|Abort/ })).toBeNull()
  })

  it('says in words whether each machine is online or offline, and when an offline one was last seen', async () => {
    show()
    const [first, second] = await cards('study')
    expect(within(first!).getByTestId('machine-online')).toHaveTextContent('Online')
    expect(within(second!).getByTestId('machine-online')).toHaveTextContent('Offline')
    expect(second).toHaveTextContent(/last seen/i)
    expect(first).not.toHaveTextContent(/last seen/i)
    expect(first).toHaveTextContent('linux')
  })

  it('shows each machine\'s load and what its monitoring says of it, and how many apps and coding agents it has', async () => {
    show([edge, machine({ id: 'study', name: 'study', agents: [{ id: 'codex', title: 'Codex', state: 'ready', source: 'found' }] })])
    const [first] = await cards('study')
    await waitFor(() => expect(within(first!).getByRole('meter', { name: 'Disk' })).toHaveAttribute('aria-valuenow', '95'))
    expect(within(first!).getByRole('meter', { name: 'Processor' })).toHaveAttribute('aria-valuenow', '30')
    expect(within(first!).getByRole('meter', { name: 'Memory' })).toHaveAttribute('aria-valuenow', '50')
    expect(first).toHaveTextContent('Needs attention')
    expect(first).toHaveTextContent('the disk is 95% full')
    expect(first).toHaveTextContent('2 apps · 1 coding agent')
  })

  it('says a machine nothing measured is not measured, never a dash', async () => {
    show()
    const [first, second] = await cards('study')
    await waitFor(() => expect(within(first!).getByRole('meter', { name: 'Disk' })).toHaveAttribute('aria-valuenow', '95'))
    for (const label of ['Processor', 'Memory', 'Disk']) expect(within(second!).getByRole('meter', { name: label }).parentElement).toHaveTextContent(`${label}not measured`)
    expect(second).not.toHaveTextContent('—')
  })

  it('says a machine\'s measurements are being read while they are, rather than showing them empty', async () => {
    vi.mocked(infrastructureApi.getInfrastructure).mockReturnValue(new Promise(() => {}))
    show()
    for (const card of await cards('edge')) {
      expect(card).toHaveTextContent('Reading its measurements…')
      expect(within(card).queryByRole('meter')).toBeNull()
      expect(card).not.toHaveTextContent('not measured')
    }
  })

  it('says it could not read the machines\' measurements, rather than that nothing is measured, and shows them once Try again reads them', async () => {
    vi.mocked(infrastructureApi.getInfrastructure).mockRejectedValueOnce(new Error('Request failed with status code 502'))
    show()
    const notice = await screen.findByRole('alert')
    expect(notice.textContent).toBe('Koala could not read its machines\' measurements: Request failed with status code 502Try again')
    for (const card of await cards('edge')) {
      expect(within(card).queryByRole('meter')).toBeNull()
      expect(card).not.toHaveTextContent('not measured')
    }
    fireEvent.click(within(notice).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(within(screen.getAllByTestId('machine-card')[0]!).getAllByRole('meter')).toHaveLength(3))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says a machine that has reported no cluster has none, with nothing measured of it', async () => {
    show([machine()], [])
    const [only] = await cards('My Laptop')
    expect(only).toHaveTextContent('It has reported no cluster yet, so nothing on it is measured.')
    expect(within(only!).queryByRole('meter')).toBeNull()
  })

  it('still shows a cluster whose machine is not among the machines, and says so', async () => {
    show([machine()], [{ id: 'c-old', name: 'old box', machineId: 'gone', status: 'offline' }] as Cluster[])
    const [, old] = await cards('My Laptop')
    expect(old).toHaveTextContent('old box')
    expect(old).toHaveTextContent('Its machine is not among your machines.')
    expect(within(old!).getByRole('link', { name: 'Open old box' })).toHaveAttribute('href', '#/machines/c-old')
    expect(within(old!).queryByTestId('machine-online')).toBeNull()
  })

  it('shows a machine\'s GPU whose driver is not installed, as its report says', async () => {
    show([machine({ gpus: [], gpuProblems: [], gpusWithoutDriver: [{ vendor: 'nvidia', device: 'GA102 [GeForce RTX 3090]', count: 1 }] })], [])
    expect(await screen.findByText('GPUs: 1 × NVIDIA GA102 [GeForce RTX 3090], its driver is not installed')).toBeDefined()
  })

  it('shows each machine\'s GPUs and any problem reading them, as its report says', async () => {
    show([
      machine({ gpus: [{ vendor: 'nvidia', model: 'NVIDIA GeForce RTX 3090', memoryMiB: 24576, count: 2, runtime: true }], gpuProblems: ['the AMD kernel driver does not answer'] }),
      machine({ id: 'dev-2', name: 'Toolkit Missing', gpus: [{ vendor: 'nvidia', model: 'RTX 4090', memoryMiB: 24576, count: 1, runtime: false }] }),
    ], [])
    await cards('My Laptop')
    expect(screen.getByText('GPUs: 2 × NVIDIA GeForce RTX 3090, 24 GiB each')).toBeDefined()
    expect(screen.getByText('GPUs could not be read: the AMD kernel driver does not answer')).toBeDefined()
    expect(screen.getByText('GPUs: 1 × RTX 4090, 24 GiB each, not usable yet: NVIDIA\'s CDI support is not installed')).toBeDefined()
  })

  it('badges an online machine as raw access while its agent is one from before bubblewrap, and an offline one not at all', async () => {
    show([machine(), machine({ id: 'dev-2', name: 'Old Desktop', online: false, agentsConfined: true })], [])
    const [laptop, desktop] = await cards('My Laptop')
    expect(within(laptop!).getByText(/raw access/i)).toHaveAttribute('title', 'This machine\'s agent has not said it runs coding agents and commands inside bubblewrap, so they run directly on the host, with no isolation')
    expect(within(laptop!).queryByText(/in bubblewrap/i)).toBeNull()
    expect(within(desktop!).queryByText(/raw access/i)).toBeNull()
    expect(within(desktop!).queryByText(/bubblewrap/i)).toBeNull()
  })

  it('says a machine runs its agents and commands in bubblewrap once its own report does, and what that keeps from them', async () => {
    show([machine({ agentsConfined: true })], [])
    const [laptop] = await cards('My Laptop')
    expect(within(laptop!).getByText('in bubblewrap')).toHaveAttribute('title', 'Coding agents and Koala\'s commands on this machine run inside bubblewrap: each writes only its own workspace, an agent\'s own sign-in folder and your build caches, reads the rest of your home but the places hidden under Coding agents, and never reaches the machine\'s cluster')
    expect(within(laptop!).queryByText(/raw access/i)).toBeNull()
  })

  it('says a machine that refuses runs no agents and no commands, and why', async () => {
    show([machine({ agentsRefused: 'bubblewrap is not installed here' })], [])
    const [laptop] = await cards('My Laptop')
    expect(laptop!).toHaveTextContent('Runs no coding agents and no commands for Koala: bubblewrap is not installed here')
    expect(within(laptop!).queryByText(/raw access/i)).toBeNull()
  })

  it('says on each machine whether its agent is up to date, failed to update and why, or is too old to update itself', async () => {
    show([
      machine({ id: 'a', name: 'desk', agentUpdate: { state: 'current', current: 'b'.repeat(64), running: 'b'.repeat(64) } }),
      machine({ id: 'b', name: 'laptop', agentUpdate: { state: 'failed', current: 'b'.repeat(64), running: 'a'.repeat(64), reason: 'npm ci failed: npm error network' } }),
      machine({ id: 'c', name: 'old box', agentUpdate: { state: 'too-old', current: 'b'.repeat(64) } }),
      machine({ id: 'd', name: 'fresh' }),
    ], [])
    expect(await screen.findByText('Its agent is up to date.')).toBeDefined()
    expect(screen.getByText(/could not update itself: npm ci failed: npm error network\. It keeps running the agent it has/)).toBeDefined()
    expect(screen.getByText(/too old to update itself\. Run the command from Machines on it again/)).toBeDefined()
    expect(screen.getAllByTestId('agent-update')).toHaveLength(3)
  })

  it('says it could not read the machines rather than showing none, and shows them once Try again reads them', async () => {
    vi.mocked(machinesApi.listLocalAgentDevices).mockRejectedValueOnce(new Error('Request failed with status code 500')).mockResolvedValue([machine()] as never)
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MachinesPage clusters={clusters} />
      </QueryClientProvider>,
    )
    const notice = await screen.findByRole('alert')
    expect(notice.textContent).toBe('Koala could not read its machines: Request failed with status code 500Try again')
    expect(screen.queryAllByTestId('machine-card')).toHaveLength(0)
    expect(screen.queryByText(/You have no machines yet/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('My Laptop')).toBeDefined()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says there are no machines only once they were read and there are none', async () => {
    show([], [])
    expect(screen.getByRole('status')).toHaveTextContent('Reading your machines…')
    expect(await screen.findByText('You have no machines yet. Add this computer, or any other of yours.')).toBeInTheDocument()
  })

  it('offers the way to servers\' prices under More room', async () => {
    show()
    const room = screen.getByRole('region', { name: 'More room' })
    expect(room).toHaveTextContent('Rent a server')
    expect(within(room).getByRole('link', { name: 'See prices' })).toHaveAttribute('href', '#/machines/rent')
  })
})
