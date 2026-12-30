import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MACHINE_MODELS_CHANGED } from '@koala/engine-core/downloaded-models'
import * as infrastructureApi from '../../infrastructure/api/infrastructure'
import type { InfrastructureOverview } from '../../infrastructure/api/infrastructure'
import type { Cluster } from '../../infrastructure'
import type { Deployment } from '../../apps'
import { useShellStore } from '../../platform/stores/shell'
import { socketHandlers as handlers } from '../../../test/socket-events'
import * as machinesApi from '../api'
import type { MachineTab } from '../lib/machine-address'
import { machine } from '../testing/machine'
import { MachineAt } from './MachineAt'

vi.mock('../api', async (orig) => (await import('../../../test/mocked-module')).withMocked(
  orig<typeof machinesApi>,
  'listLocalAgentDevices', 'setMachineAgents', 'setMachineAgentSignIn', 'setHiddenFolders', 'installMachineAdapter', 'getMachineRemoval', 'deleteLocalAgentDevice', 'listMachineModels', 'removeMachineModel',
))

vi.mock('../../infrastructure/components/ClusterPage', () => {
  const ClusterPage = ({ clusterId }: { clusterId: string }) => <p data-testid="cluster-page-of">{clusterId}</p>
  return { ClusterPage, default: ClusterPage }
})

vi.mock('../../infrastructure/api/infrastructure', async (orig) => (await import('../../../test/mocked-module')).withMocked(orig<typeof infrastructureApi>, 'getInfrastructure'))

vi.mock('../../platform/stores/socket', () => import('../../../test/socket-events'))

const clusters = [{ id: 'c-1', name: 'My Laptop', machineId: 'dev-1', status: 'healthy' }] as Cluster[]

const deployments = [
  { id: 'books', name: 'Books', appType: 'audiobookshelf', clusterId: 'c-1', status: 'running' },
  { id: 'photos', name: 'Photos', appType: 'immich', clusterId: 'c-1', status: 'deploying' },
  { id: 'shop', name: 'Shop', appType: 'odoo', clusterId: 'c-other', status: 'running' },
] as unknown as Deployment[]

const overview = (own: boolean) => ({
  monitoring: {
    apps: [],
    clusters: [{ id: 'c-1', name: 'My Laptop', state: 'warning', reasons: ['the disk is 95% full'], numbers: { nodes: 1, cpuShare: 0.3, memoryShare: 0.5, diskShare: 0.95 }, history: { days: 10, applied: true, can: [] }, apps: 2, own }],
  },
}) as unknown as InfrastructureOverview

interface Given { id?: string; tab?: MachineTab; clusters?: Cluster[]; deployments?: Deployment[] }

const show = (devices: unknown[] | undefined, given: Given = {}) => {
  if (devices) vi.mocked(machinesApi.listLocalAgentDevices).mockResolvedValue(devices as never)
  const onBack = vi.fn()
  const onTab = vi.fn()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const page = (now: Given) => (
    <QueryClientProvider client={client}>
      <MachineAt id={now.id ?? 'dev-1'} tab={now.tab ?? 'overview'} clusters={now.clusters ?? clusters} deployments={now.deployments ?? deployments} onTab={onTab} onBack={onBack} />
    </QueryClientProvider>
  )
  const shown = render(page(given))
  return { onBack, onTab, at: (next: Given) => shown.rerender(page({ ...given, ...next })) }
}

describe('a machine\'s page', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    handlers.clear()
    useShellStore.setState({ user: null })
    vi.mocked(infrastructureApi.getInfrastructure).mockResolvedValue(overview(true))
    vi.mocked(machinesApi.listMachineModels).mockResolvedValue({ models: [], totalBytes: 0 })
  })

  it('is headed by the machine\'s name, says whether it is online, that Koala runs on it and where Koala may work, and goes back to Machines', async () => {
    const { onBack } = show([machine({ rootDir: '/home/me/work' })])
    expect(await screen.findByRole('heading', { level: 1, name: 'My Laptop' })).toBeInTheDocument()
    expect(await screen.findByText('Online · this Koala runs here · Koala may work in /home/me/work')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back to Machines' }))
    expect(onBack).toHaveBeenCalled()
  })

  it('says a machine is offline and when it was last seen, and says nothing of Koala running on one it does not run on', async () => {
    vi.mocked(infrastructureApi.getInfrastructure).mockResolvedValue(overview(false))
    show([machine({ online: false, lastSeenAt: '2026-01-01T00:00:00Z' })])
    expect(await screen.findByText(/^Offline, last seen .* · Koala may work in \/x$/)).toBeInTheDocument()
  })

  it('has four tabs, and asks for the one chosen', async () => {
    const { onTab } = show([machine()])
    const tabs = await screen.findByRole('tablist', { name: 'My Laptop' })
    expect(within(tabs).getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Overview', 'Coding agents', 'Downloaded models', 'Details'])
    expect(within(tabs).getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(within(tabs).getByRole('tab', { name: 'Details' }))
    expect(onTab).toHaveBeenCalledWith('details')
  })

  it('says the machines are being read until they are, never that the machine is gone', () => {
    vi.mocked(machinesApi.listLocalAgentDevices).mockReturnValue(new Promise(() => {}))
    show(undefined)
    expect(screen.getByRole('status')).toHaveTextContent('Reading your machines…')
    expect(screen.queryByText(/There is no machine/)).toBeNull()
  })

  it('says it could not read the machines rather than that the machine is gone, and shows it once Try again reads them', async () => {
    vi.mocked(machinesApi.listLocalAgentDevices).mockRejectedValueOnce(new Error('Request failed with status code 500')).mockResolvedValue([machine()] as never)
    show(undefined)
    const notice = await screen.findByRole('alert')
    expect(notice.textContent).toBe('Koala could not read its machines: Request failed with status code 500Try again')
    expect(screen.queryByText(/There is no machine/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'My Laptop' })).toBeInTheDocument()
  })

  it('says there is no machine at an address none has, and goes back to Machines', async () => {
    const { onBack } = show([machine()], { id: 'gone' })
    expect(await screen.findByRole('heading', { level: 1, name: 'No machine here' })).toBeInTheDocument()
    expect(screen.getByText('There is no machine at this address. It was removed, or the address is not one Koala gave.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back to Machines' }))
    expect(onBack).toHaveBeenCalled()
  })

  it('removes a machine only once the person confirms, saying what goes and what stays, then goes back to Machines', async () => {
    vi.mocked(machinesApi.deleteLocalAgentDevice).mockResolvedValue({ ok: true } as never)
    vi.mocked(machinesApi.getMachineRemoval).mockResolvedValue({ projects: [{ id: 'p1', name: 'My Laptop - x' }, { id: 'p2', name: 'Notes' }] })
    const { onBack } = show([machine()])
    fireEvent.click(await screen.findByRole('button', { name: 'Remove machine…' }))
    expect(await screen.findByText(/leaves the private network/)).toHaveTextContent('These projects are kept only in a folder on it, so they go too: “My Laptop - x”, “Notes”. Files in /x stay on the machine.')
    expect(machinesApi.getMachineRemoval).toHaveBeenCalledWith('dev-1')
    expect(machinesApi.deleteLocalAgentDevice).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }))
    expect(screen.queryByTestId('confirm-delete')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Remove machine…' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove machine' }))
    await waitFor(() => expect(machinesApi.deleteLocalAgentDevice).toHaveBeenCalledWith('dev-1'))
    await waitFor(() => expect(onBack).toHaveBeenCalled())
  })

  it('says no project goes with a machine that has none, and offers no removal while it cannot say which go', async () => {
    vi.mocked(machinesApi.getMachineRemoval).mockRejectedValueOnce(new Error('Request failed with status code 502')).mockResolvedValue({ projects: [] })
    show([machine()])
    fireEvent.click(await screen.findByRole('button', { name: 'Remove machine…' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Koala could not read its projects that go with My Laptop: Request failed with status code 502')
    expect(screen.queryByRole('button', { name: 'Remove machine' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText(/leaves the private network/)).toHaveTextContent('No project goes with it.')
    expect(screen.getByRole('button', { name: 'Remove machine' })).toBeInTheDocument()
  })

  it('says why a machine could not be removed, and stays on its page', async () => {
    vi.mocked(machinesApi.deleteLocalAgentDevice).mockRejectedValue({ response: { data: { error: 'root is not answering since 10:02' } } })
    vi.mocked(machinesApi.getMachineRemoval).mockResolvedValue({ projects: [] })
    const { onBack } = show([machine()])
    fireEvent.click(await screen.findByRole('button', { name: 'Remove machine…' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove machine' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('root is not answering since 10:02')
    expect(onBack).not.toHaveBeenCalled()
  })
})

describe('a machine\'s Overview', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useShellStore.setState({ user: null })
    vi.mocked(infrastructureApi.getInfrastructure).mockResolvedValue(overview(true))
  })

  it('shows its load now, what its monitoring says of it, its GPUs and that commands there run on the host', async () => {
    show([machine({ gpus: [{ vendor: 'nvidia', model: 'NVIDIA GeForce RTX 3090', memoryMiB: 24576, count: 2, runtime: true }], agentUpdate: { state: 'current', current: 'b'.repeat(64), running: 'b'.repeat(64) } })])
    const now = await screen.findByRole('region', { name: 'Now' })
    await waitFor(() => expect(within(now).getByRole('meter', { name: 'Disk' })).toHaveAttribute('aria-valuenow', '95'))
    expect(within(now).getByRole('meter', { name: 'Processor' })).toHaveAttribute('aria-valuenow', '30')
    expect(now).toHaveTextContent('the disk is 95% full')
    expect(now).toHaveTextContent('GPUs: 2 × NVIDIA GeForce RTX 3090, 24 GiB each')
    expect(within(now).getByText(/raw access/i)).toBeInTheDocument()
    expect(now).toHaveTextContent('Its agent is up to date.')
  })

  it('lists the apps that run on it with how each stands, each opening its own page, and Koala itself where Koala runs', async () => {
    show([machine()])
    const running = await screen.findByRole('list', { name: 'Running here' })
    await waitFor(() => expect(running).toHaveTextContent('Koala itself'))
    expect(within(running).getAllByRole('listitem').map((row) => row.textContent)).toEqual(['RunningBooksappOpen', 'DeployingPhotosappOpen', 'Koala itselfthis Koala runs hereOpen'])
    expect(within(running).getByRole('link', { name: 'Open this Koala\'s settings' })).toHaveAttribute('href', '#/settings/koala')
    expect(within(running).getByRole('link', { name: 'Open Books' })).toHaveAttribute('href', '#/apps/books')
    expect(running).not.toHaveTextContent('Shop')
  })

  it('says none of the person\'s apps run on a machine that has none, and leaves Koala out where it does not run', async () => {
    vi.mocked(infrastructureApi.getInfrastructure).mockResolvedValue(overview(false))
    show([machine()], { deployments: [] })
    expect(await screen.findByText('None of your apps run here.')).toBeInTheDocument()
    await waitFor(() => expect(infrastructureApi.getInfrastructure).toHaveBeenCalled())
    expect(screen.queryByText('Koala itself')).toBeNull()
  })
})

describe('a machine\'s Details', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useShellStore.setState({ user: null })
    vi.mocked(infrastructureApi.getInfrastructure).mockResolvedValue(overview(true))
  })

  it('is everything on the machine\'s cluster', async () => {
    show([machine()], { tab: 'details' })
    expect(await screen.findByTestId('cluster-page-of')).toHaveTextContent('c-1')
  })

  it('opens at the address of its cluster too, which is what an alert\'s mail knows', async () => {
    show([machine()], { id: 'c-1', tab: 'details' })
    expect(await screen.findByRole('heading', { level: 1, name: 'My Laptop' })).toBeInTheDocument()
    expect(screen.getByTestId('cluster-page-of')).toHaveTextContent('c-1')
  })

  it('says a machine that has reported no cluster has nothing on it to show', async () => {
    show([machine()], { tab: 'details', clusters: [] })
    expect(await screen.findByText('My Laptop has reported no cluster yet, so there is nothing on it to show.')).toBeInTheDocument()
    expect(screen.queryByTestId('cluster-page-of')).toBeNull()
  })

  it('still shows a cluster whose machine is not among the machines, with nothing to remove and no agents or models to read', async () => {
    const old = [{ id: 'c-old', name: 'old box', machineId: 'gone', status: 'offline' }] as Cluster[]
    const { at } = show([machine()], { id: 'c-old', tab: 'details', clusters: old })
    expect(await screen.findByRole('heading', { level: 1, name: 'old box' })).toBeInTheDocument()
    expect(screen.getByText('Its machine is not among your machines.')).toBeInTheDocument()
    expect(screen.getByTestId('cluster-page-of')).toHaveTextContent('c-old')
    expect(screen.queryByRole('button', { name: 'Remove machine…' })).toBeNull()
    at({ tab: 'agents' })
    expect(screen.getByText('Its machine is not among your machines, so its coding agents cannot be read.')).toBeInTheDocument()
    at({ tab: 'models' })
    expect(screen.getByText('Its machine is not among your machines, so its downloaded models cannot be read.')).toBeInTheDocument()
  })
})

describe('a machine\'s Coding agents', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useShellStore.setState({ user: null })
    vi.mocked(infrastructureApi.getInfrastructure).mockResolvedValue(overview(true))
  })

  const agents = (devices: unknown[]) => show(devices, { tab: 'agents' })

  it('shows the coding agents the machine found, and installs one it needs, naming it on its button', async () => {
    vi.mocked(machinesApi.installMachineAdapter).mockResolvedValue({ ok: true, output: 'added 1 package' })
    agents([machine({
      agentsAt: '2026-10-15T12:00:00Z',
      agents: [
        { id: 'gemini', title: 'Gemini CLI', state: 'ready', source: 'found', command: '/usr/bin/gemini', args: ['--acp'], name: 'Gemini CLI', version: '0.61.0', signIn: [{ id: 'oauth-personal', name: 'Log in with Google' }] },
        { id: 'claude', title: 'Claude Code', state: 'needs-adapter', source: 'found', adapter: '@agentclientprotocol/claude-agent-acp', reason: 'Claude Code is installed, but it speaks ACP through @agentclientprotocol/claude-agent-acp, which is not installed' },
      ],
    })])
    expect(await screen.findByText('Gemini CLI')).toBeDefined()
    expect(screen.getByText('0.61.0')).toBeDefined()
    expect(screen.getByText('/usr/bin/gemini --acp')).toBeDefined()
    expect(screen.getByRole('option', { name: 'Log in with Google' })).toBeDefined()
    expect(screen.getByText('needs its adapter')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'Install Claude Code' }))
    await waitFor(() => expect(machinesApi.installMachineAdapter).toHaveBeenCalledWith('dev-1', 'claude'))
    expect(await screen.findByText(/added 1 package/)).toBeDefined()
  })

  it('says why a coding agent that opened no session has no models, in the agent\'s own words', async () => {
    agents([machine({
      agentsAt: '2026-10-15T12:00:00Z',
      agents: [
        {
          id: 'gemini', title: 'Gemini CLI', state: 'ready', source: 'found', command: '/usr/bin/gemini', args: ['--acp'], name: 'Gemini CLI', version: '0.61.0',
          noSession: 'Gemini CLI is no longer supported for individuals; use Antigravity instead',
        },
        {
          id: 'goose', title: 'Goose', state: 'ready', source: 'found', command: '/home/bo/.local/share/koala/agents/goose/goose', args: ['acp'], name: 'goose', version: '1.59.2',
          noSession: 'Failed to resolve provider and model: Configuration value not found: GOOSE_PROVIDER',
        },
      ],
    })])
    expect(await screen.findByText(/Gemini CLI is no longer supported for individuals; use Antigravity instead/)).toBeDefined()
    expect(screen.getByText(/Failed to resolve provider and model: Configuration value not found: GOOSE_PROVIDER/)).toBeDefined()
  })

  it('asks how an agent that signs in signs in on the machine, says it runs only once chosen, and keeps the choice', async () => {
    vi.mocked(machinesApi.setMachineAgentSignIn).mockResolvedValue(machine() as never)
    const signIn = [{ id: 'oauth-personal', name: 'Log in with Google' }, { id: 'gemini-api-key', name: 'Use Gemini API key' }]
    agents([machine({ agentsAt: '2026-10-15T12:00:00Z', agentSignIns: {}, agents: [{ id: 'antigravity', title: 'Antigravity', state: 'ready', source: 'found', signIn, noSession: 'Authentication required' }] })])
    expect(await screen.findByText('Choose how Antigravity signs in on My Laptop: it runs nothing until you do.')).toBeDefined()
    fireEvent.change(screen.getByLabelText('How Antigravity signs in'), { target: { value: 'oauth-personal' } })
    await waitFor(() => expect(machinesApi.setMachineAgentSignIn).toHaveBeenCalledWith('dev-1', 'antigravity', 'oauth-personal'))
  })

  it('asks for no choice when an agent works as it is signed in already, and still lets the person pick another way', async () => {
    vi.mocked(machinesApi.setMachineAgentSignIn).mockResolvedValue(machine() as never)
    const signIn = [{ id: 'api-key', name: 'API Key' }, { id: 'chat-gpt', name: 'ChatGPT' }]
    agents([machine({ agentsAt: '2026-10-15T12:00:00Z', agentSignIns: {}, agents: [{ id: 'codex', title: 'Codex', state: 'ready', source: 'found', signIn }] })])
    const picker = await screen.findByLabelText('How Codex signs in')
    expect(picker).toHaveDisplayValue('as it is signed in already')
    expect(screen.queryByText(/Choose how Codex signs in/)).toBeNull()
    fireEvent.change(picker, { target: { value: 'chat-gpt' } })
    await waitFor(() => expect(machinesApi.setMachineAgentSignIn).toHaveBeenCalledWith('dev-1', 'codex', 'chat-gpt'))
  })

  it('shows the way an agent was chosen to sign in, and nothing to choose for an agent that needs no sign-in', async () => {
    const signIn = [{ id: 'oauth-personal', name: 'Log in with Google' }]
    agents([machine({ agentsAt: '2026-10-15T12:00:00Z', agentSignIns: { antigravity: 'oauth-personal' }, agents: [
      { id: 'antigravity', title: 'Antigravity', state: 'ready', source: 'found', signIn },
      { id: 'goose', title: 'Goose', state: 'ready', source: 'found' },
    ] })])
    expect((await screen.findByLabelText('How Antigravity signs in') as HTMLSelectElement).value).toBe('oauth-personal')
    expect(screen.queryByText(/Choose how Antigravity signs in/)).toBeNull()
    expect(screen.queryByLabelText('How Goose signs in')).toBeNull()
  })

  it('cannot install on a machine that is not connected', async () => {
    agents([machine({ online: false, agentsAt: '2026-10-15T12:00:00Z', agents: [{ id: 'codex', title: 'Codex', state: 'needs-adapter', source: 'found', adapter: '@agentclientprotocol/codex-acp' }] })])
    expect(await screen.findByRole('button', { name: 'Install Codex' })).toHaveProperty('disabled', true)
  })

  it('adds an agent by hand to the ones the machine already has', async () => {
    vi.mocked(machinesApi.setMachineAgents).mockResolvedValue(machine() as never)
    agents([machine({ manualAgents: [{ id: 'goose', command: 'goose', args: ['acp'] }] })])
    fireEvent.click(await screen.findByText(/add an agent by hand/i))
    fireEvent.change(screen.getByLabelText('Agent id'), { target: { value: 'antigravity' } })
    fireEvent.change(screen.getByLabelText('Agent name'), { target: { value: 'Antigravity' } })
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: '/opt/agy/agy_acp_server.par' } })
    fireEvent.change(screen.getByLabelText('Arguments'), { target: { value: '--uid=' } })
    fireEvent.click(screen.getByRole('button', { name: /add it/i }))
    await waitFor(() => expect(machinesApi.setMachineAgents).toHaveBeenCalledWith('dev-1', [
      { id: 'goose', command: 'goose', args: ['acp'] },
      { id: 'antigravity', title: 'Antigravity', command: '/opt/agy/agy_acp_server.par', args: ['--uid='] },
    ]))
  })

  it('says a machine runs no agents, why, as the machine said it, and has it look again when asked', async () => {
    const why = 'bubblewrap is not installed here, and coding agents run only inside it. Install it with: sudo dnf install -y bubblewrap'
    const manualAgents = [{ id: 'mine', command: '/opt/mine', args: [] }]
    vi.mocked(machinesApi.setMachineAgents).mockResolvedValue(machine() as never)
    agents([machine({ agentsRefused: why, manualAgents, agents: [{ id: 'gemini', title: 'Gemini CLI', state: 'refused', source: 'found', reason: why }] })])
    const said = await screen.findByRole('alert')
    expect(said).toHaveTextContent(`My Laptop runs no coding agents and no commands for Koala: ${why}`)
    expect(screen.getAllByText(/sudo dnf install/)).toHaveLength(1)
    expect(screen.getByText('refused')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
    await waitFor(() => expect(machinesApi.setMachineAgents).toHaveBeenCalledWith('dev-1', manualAgents))
  })

  it('adds an agent by hand with the folder it signs in from', async () => {
    vi.mocked(machinesApi.setMachineAgents).mockResolvedValue(machine() as never)
    agents([machine()])
    fireEvent.click(await screen.findByText(/add an agent by hand/i))
    fireEvent.change(screen.getByLabelText('Agent id'), { target: { value: 'mine' } })
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: '/opt/mine' } })
    fireEvent.change(screen.getByLabelText('Sign-in folder'), { target: { value: '~/.mine' } })
    expect(screen.getByText('Name the folder that keeps its sign-in if it has one: the agent may write there, and no other agent sees it.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /add it/i }))
    await waitFor(() => expect(machinesApi.setMachineAgents).toHaveBeenCalledWith('dev-1', [{ id: 'mine', command: '/opt/mine', args: [], signInFolder: '~/.mine' }]))
  })

  it('takes away an agent that was added by hand, and offers that for no agent the machine found', async () => {
    vi.mocked(machinesApi.setMachineAgents).mockResolvedValue(machine() as never)
    agents([machine({
      agentsAt: '2026-10-15T12:00:00Z',
      manualAgents: [{ id: 'goose', command: 'goose', args: ['acp'] }, { id: 'agy', command: 'agy', args: [] }],
      agents: [
        { id: 'goose', title: 'Goose', state: 'ready', source: 'by-hand' },
        { id: 'codex', title: 'Codex', state: 'ready', source: 'found' },
      ],
    })])
    expect(await screen.findByText('added by hand')).toBeInTheDocument()
    expect(screen.getAllByTitle('Remove this agent')).toHaveLength(1)
    fireEvent.click(screen.getByTitle('Remove this agent'))
    await waitFor(() => expect(machinesApi.setMachineAgents).toHaveBeenCalledWith('dev-1', [{ id: 'agy', command: 'agy', args: [] }]))
  })

  it('says a machine\'s coding agents are not set up, why, and how to set them up, as the machine reported', async () => {
    agents([machine({ agentsAt: '2026-10-15T12:00:00Z', agentsNotSetUp: 'the ACP registry could not be reached' })])
    const said = await screen.findByText(/The coding agents are not set up/)
    expect(said.textContent).toBe('The coding agents are not set up: the ACP registry could not be reached. Running the command that adds My Laptop again sets them up.')
    expect(screen.queryByText('None found on this machine.')).toBeNull()
  })

  it('says a machine found no agents, once it has looked', async () => {
    agents([machine({ agentsAt: '2026-10-15T12:00:00Z' })])
    expect(await screen.findByText('None found on this machine.')).toBeDefined()
  })

  const REACH = { hidden: ['~/.ssh, except known_hosts, allowed_signers and *.pub', '~/clients'], writable: ['~/.npm'] }
  const openReach = async () => fireEvent.click(await screen.findByRole('button', { name: 'What agents reach in your home' }))

  it('shows what of the home is hidden and what may be written on the machine, as the machine said it, and that a secret kept anywhere else can be read', async () => {
    agents([machine({ agentsConfined: true, agentsReach: REACH, hiddenFolders: ['~/clients'] })])
    await openReach()
    const items = (list: string) => within(screen.getByRole('list', { name: list })).getAllByRole('listitem').map((item) => item.textContent)
    expect(items('Hidden')).toEqual(REACH.hidden)
    expect(items('Writable')).toEqual(REACH.writable)
    expect(items('Folders you hid')).toEqual(['~/clients'])
    expect(screen.getByText(/A secret kept anywhere else can be read, such as a token in a shell startup file or in another project\./)).toBeInTheDocument()
  })

  it('says when there is no build cache to write in', async () => {
    agents([machine({ agentsConfined: true, agentsReach: { hidden: ['~/.ssh'], writable: [] } })])
    await openReach()
    expect(screen.getByText(/There are no build caches here to write in/)).toBeInTheDocument()
  })

  it('says when a machine has not said what it hides', async () => {
    agents([machine({ name: 'Older' })])
    await openReach()
    expect(screen.getByText('Older has not said yet what it hides and what may be written there.')).toBeInTheDocument()
  })

  it('hides one more folder and shows one again, sending the whole list, and says when it takes effect', async () => {
    vi.mocked(machinesApi.setHiddenFolders).mockResolvedValue({} as never)
    agents([machine({ agentsConfined: true, agentsReach: REACH, hiddenFolders: ['~/clients'] })])
    await openReach()
    expect(screen.getByText(/takes effect the next time an agent or command starts/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Hide it' })).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Folder to hide'), { target: { value: ' ~/Private ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Hide it' }))
    await waitFor(() => expect(machinesApi.setHiddenFolders).toHaveBeenCalledWith('dev-1', ['~/clients', '~/Private']))
    await waitFor(() => expect(screen.getByLabelText('Folder to hide')).toHaveValue(''))
    fireEvent.click(screen.getByRole('button', { name: 'Stop hiding ~/clients' }))
    await waitFor(() => expect(machinesApi.setHiddenFolders).toHaveBeenLastCalledWith('dev-1', []))
  })

  it('says why a folder could not be hidden, keeping what was typed', async () => {
    vi.mocked(machinesApi.setHiddenFolders).mockRejectedValue(new Error('/usr cannot be hidden: every program on the machine needs it'))
    agents([machine({ agentsConfined: true, agentsReach: REACH })])
    await openReach()
    fireEvent.change(screen.getByLabelText('Folder to hide'), { target: { value: '/usr' } })
    fireEvent.click(screen.getByRole('button', { name: 'Hide it' }))
    expect(await screen.findByText('/usr cannot be hidden: every program on the machine needs it')).toBeInTheDocument()
    expect(screen.getByLabelText('Folder to hide')).toHaveValue('/usr')
  })
})

describe('a machine\'s Downloaded models', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    handlers.clear()
    useShellStore.setState({ user: null })
    vi.mocked(infrastructureApi.getInfrastructure).mockResolvedValue(overview(true))
  })

  const models = (devices: unknown[], id = 'dev-1') => show(devices, { tab: 'models', id })

  it('lists downloaded models with human-readable sizes and total, blocks removing one in use, and confirms before removing an unused model', async () => {
    vi.mocked(machinesApi.listMachineModels).mockResolvedValue({
      totalBytes: 20_401_094_656 + 1_000_000_000,
      models: [
        {
          cache: 'vllm-model-cache',
          folder: 'amd-qwen3-8-27b',
          sizeBytes: 20_401_094_656,
          complete: true,
          usedBy: [{ id: 'dep-1', name: 'qwen-main', appType: 'vllm', model: 'amd/Qwen3.8-27B' }],
        },
        {
          cache: 'vllm-model-cache',
          folder: 'qwen-0-5b',
          sizeBytes: 1_000_000_000,
          complete: false,
          usedBy: [],
        },
      ],
    })
    vi.mocked(machinesApi.removeMachineModel).mockResolvedValue({ removed: true })
    models([machine()])

    expect(await screen.findByText('amd-qwen3-8-27b')).toBeDefined()
    expect(screen.getByText('qwen-0-5b')).toBeDefined()
    expect(screen.getByText('19 GB')).toBeDefined()
    expect(screen.getByText('954 MB')).toBeDefined()
    expect(screen.getByText('20 GB total')).toBeDefined()
    expect(screen.getByText('partial')).toBeDefined()
    expect(screen.getByText(/in use by qwen-main/i)).toBeDefined()
    expect(screen.getAllByText('vLLM')).toHaveLength(2)
    expect(screen.getByRole('link', { name: 'Run a model' })).toHaveAttribute('href', '#/models/run/c-1')

    const removeInUse = screen.getByRole('button', { name: 'Remove amd-qwen3-8-27b' })
    expect(removeInUse).toHaveProperty('disabled', true)

    fireEvent.click(screen.getByRole('button', { name: 'Remove qwen-0-5b' }))
    expect(machinesApi.removeMachineModel).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }))
    expect(screen.queryByTestId('confirm-delete')).toBeNull()
    expect(machinesApi.removeMachineModel).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Remove qwen-0-5b' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove model' }))
    await waitFor(() => expect(machinesApi.removeMachineModel).toHaveBeenCalledWith('dev-1', 'vllm-model-cache', 'qwen-0-5b'))
  })

  it('refreshes downloaded models live when a machine reports a change or all machines are invalidated', async () => {
    vi.mocked(machinesApi.listMachineModels).mockResolvedValue({ totalBytes: 0, models: [] })
    models([machine()])

    expect(await screen.findByText('No downloaded models on this machine.')).toBeDefined()

    vi.mocked(machinesApi.listMachineModels).mockResolvedValue({
      totalBytes: 1_000_000_000,
      models: [{ cache: 'vllm-model-cache', folder: 'fresh-model', sizeBytes: 1_000_000_000, complete: true, usedBy: [] }],
    })
    handlers.get(MACHINE_MODELS_CHANGED)!({ deviceId: 'dev-1' })
    expect(await screen.findByText('fresh-model')).toBeDefined()

    vi.mocked(machinesApi.listMachineModels).mockResolvedValue({
      totalBytes: 2_000_000_000,
      models: [{ cache: 'vllm-model-cache', folder: 'second-model', sizeBytes: 2_000_000_000, complete: true, usedBy: [] }],
    })
    handlers.get(MACHINE_MODELS_CHANGED)!({})
    expect(await screen.findByText('second-model')).toBeDefined()
  })

  it('says it could not read a machine\'s downloaded models, and lists them once Try again reads them', async () => {
    vi.mocked(machinesApi.listMachineModels).mockRejectedValueOnce(new Error('Request failed with status code 502')).mockResolvedValue({
      totalBytes: 512,
      models: [{ cache: 'tabbyapi-model-cache', folder: 'exl2-tiny', sizeBytes: 512, complete: true, usedBy: [] }],
    })
    models([machine()])
    const notice = await screen.findByRole('alert')
    expect(notice.textContent).toBe('Koala could not read its downloaded models on My Laptop: Request failed with status code 502Try again')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('exl2-tiny')).toBeDefined()
    expect(screen.getByText('TabbyAPI')).toBeDefined()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('names the engine of a Radiance model, and offers no way to run a model on a machine with no cluster', async () => {
    vi.mocked(machinesApi.listMachineModels).mockResolvedValue({
      totalBytes: 3_267_162_194,
      models: [{ cache: 'radiance-model-cache', folder: 'minicpm5-rad', sizeBytes: 3_267_162_194, complete: false, usedBy: [] }],
    })
    show([machine()], { tab: 'models', clusters: [] })
    expect(await screen.findByText('minicpm5-rad')).toBeDefined()
    expect(screen.getByText('Radiance')).toBeDefined()
    expect(screen.queryByRole('link', { name: 'Run a model' })).toBeNull()
  })

  it('says downloaded models cannot be read when a machine is offline, and surfaces removal errors clearly', async () => {
    vi.mocked(machinesApi.listMachineModels).mockResolvedValue({
      totalBytes: 512,
      models: [{ cache: 'tabbyapi-model-cache', folder: 'exl2-tiny', sizeBytes: 512, complete: true, usedBy: [] }],
    })
    vi.mocked(machinesApi.removeMachineModel).mockRejectedValue({ response: { data: { error: 'permission denied removing exl2-tiny' } } })
    const { at } = models([
      machine({ id: 'dev-off', name: 'Off Box', online: false }),
      machine({ id: 'dev-on', name: 'On Box', online: true }),
    ], 'dev-off')

    expect(await screen.findByText(/Offline — connect this machine to inspect or remove downloaded models/i)).toBeDefined()
    expect(screen.queryByText('exl2-tiny')).toBeNull()
    at({ id: 'dev-on' })
    expect(await screen.findByText('exl2-tiny')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'Remove exl2-tiny' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove model' }))
    expect(await screen.findByText(/permission denied removing exl2-tiny/)).toBeDefined()
  })
})
