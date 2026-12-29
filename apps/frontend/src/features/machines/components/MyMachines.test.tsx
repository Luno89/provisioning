import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MACHINE_MODELS_CHANGED } from '@koala/engine-core/downloaded-models';
import MyMachines from './MyMachines';
import * as localAgentsApi from '../api';
import { socketHandlers as handlers } from '../../../test/socket-events';

vi.mock('../../platform/stores/socket', () => import('../../../test/socket-events'));

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof localAgentsApi>()),
  listLocalAgentDevices: vi.fn(),
  createMachineJoinCode: vi.fn(),
  setMachineAgents: vi.fn(),
  setMachineAgentSignIn: vi.fn(),
  setHiddenFolders: vi.fn(),
  installMachineAdapter: vi.fn(),
  deleteLocalAgentDevice: vi.fn(),
  listMachineModels: vi.fn(),
  removeMachineModel: vi.fn(),
}));

const machine = (overrides: Record<string, unknown> = {}) => ({
  id: 'dev-1', name: 'My Laptop', rootDir: '/x', createdAt: '2026-01-01T00:00:00Z', online: true, agents: [], manualAgents: [], agentSignIns: {}, hiddenFolders: [], ...overrides,
});

const renderPanel = (localAgents: unknown[] = []) => {
  vi.mocked(localAgentsApi.listLocalAgentDevices).mockResolvedValue(localAgents as never);
  vi.mocked(localAgentsApi.listMachineModels).mockResolvedValue({ models: [], totalBytes: 0 });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MyMachines />
    </QueryClientProvider>,
  );
};


describe('My Machines', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    handlers.clear();
  });

  it('gives the one-line command that adds a machine, and says how long it works', async () => {
    vi.mocked(localAgentsApi.createMachineJoinCode).mockResolvedValue({
      code: 'abc', command: 'curl -fsSL https://koala.example/machine.sh | sh -s -- abc', expiresAt: '2026-10-15T13:00:00Z',
    });
    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: /get the command/i }));
    expect(await screen.findByText('curl -fsSL https://koala.example/machine.sh | sh -s -- abc')).toBeDefined();
    expect(screen.getByText(/It works once, until/)).toBeDefined();
  });

  it('removes a machine only once the person confirms, saying what goes and what stays', async () => {
    vi.mocked(localAgentsApi.deleteLocalAgentDevice).mockResolvedValue({ ok: true } as never);
    renderPanel([machine()]);
    fireEvent.click(await screen.findByTitle('Remove this machine'));
    expect(localAgentsApi.deleteLocalAgentDevice).not.toHaveBeenCalled();
    expect(screen.getByText(/leaves the private network/)).toBeDefined();
    expect(screen.getByText(/Files in \/x stay on the machine/)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
    expect(screen.queryByTestId('confirm-delete')).toBeNull();
    fireEvent.click(screen.getByTitle('Remove this machine'));
    fireEvent.click(screen.getByRole('button', { name: 'Remove machine' }));
    await waitFor(() => expect(localAgentsApi.deleteLocalAgentDevice).toHaveBeenCalledWith('dev-1'));
  });

  it('shows the coding agents each machine found, and installs one it needs, naming it on its button', async () => {
    vi.mocked(localAgentsApi.installMachineAdapter).mockResolvedValue({ ok: true, output: 'added 1 package' });
    renderPanel([machine({
      agentsAt: '2026-10-15T12:00:00Z',
      agents: [
        { id: 'gemini', title: 'Gemini CLI', state: 'ready', source: 'found', command: '/usr/bin/gemini', args: ['--acp'], name: 'Gemini CLI', version: '0.61.0', signIn: [{ id: 'oauth-personal', name: 'Log in with Google' }] },
        { id: 'claude', title: 'Claude Code', state: 'needs-adapter', source: 'found', adapter: '@agentclientprotocol/claude-agent-acp', reason: 'Claude Code is installed, but it speaks ACP through @agentclientprotocol/claude-agent-acp, which is not installed' },
      ],
    })]);
    expect(await screen.findByText('Gemini CLI')).toBeDefined();
    expect(screen.getByText('0.61.0')).toBeDefined();
    expect(screen.getByText('/usr/bin/gemini --acp')).toBeDefined();
    expect(screen.getByRole('option', { name: 'Log in with Google' })).toBeDefined();
    expect(screen.getByText('needs its adapter')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Install Claude Code' }));
    await waitFor(() => expect(localAgentsApi.installMachineAdapter).toHaveBeenCalledWith('dev-1', 'claude'));
    expect(await screen.findByText(/added 1 package/)).toBeDefined();
  });

  it('says why a coding agent that opened no session has no models, in the agent\'s own words', async () => {
    renderPanel([machine({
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
    })]);
    expect(await screen.findByText(/Gemini CLI is no longer supported for individuals; use Antigravity instead/)).toBeDefined();
    expect(screen.getByText(/Failed to resolve provider and model: Configuration value not found: GOOSE_PROVIDER/)).toBeDefined();
  });

  it('asks how an agent that signs in signs in on the machine, says it runs only once chosen, and keeps the choice', async () => {
    vi.mocked(localAgentsApi.setMachineAgentSignIn).mockResolvedValue(machine() as never);
    const signIn = [{ id: 'oauth-personal', name: 'Log in with Google' }, { id: 'gemini-api-key', name: 'Use Gemini API key' }];
    renderPanel([machine({ agentsAt: '2026-10-15T12:00:00Z', agentSignIns: {}, agents: [{ id: 'antigravity', title: 'Antigravity', state: 'ready', source: 'found', signIn, noSession: 'Authentication required' }] })]);
    expect(await screen.findByText('Choose how Antigravity signs in on My Laptop: it runs nothing until you do.')).toBeDefined();
    fireEvent.change(screen.getByLabelText('How Antigravity signs in'), { target: { value: 'oauth-personal' } });
    await waitFor(() => expect(localAgentsApi.setMachineAgentSignIn).toHaveBeenCalledWith('dev-1', 'antigravity', 'oauth-personal'));
  });

  it('asks for no choice when an agent works as it is signed in already, and still lets the person pick another way', async () => {
    vi.mocked(localAgentsApi.setMachineAgentSignIn).mockResolvedValue(machine() as never);
    const signIn = [{ id: 'api-key', name: 'API Key' }, { id: 'chat-gpt', name: 'ChatGPT' }];
    renderPanel([machine({ agentsAt: '2026-10-15T12:00:00Z', agentSignIns: {}, agents: [{ id: 'codex', title: 'Codex', state: 'ready', source: 'found', signIn }] })]);
    const picker = await screen.findByLabelText('How Codex signs in');
    expect(picker).toHaveDisplayValue('as it is signed in already');
    expect(screen.queryByText(/Choose how Codex signs in/)).toBeNull();
    fireEvent.change(picker, { target: { value: 'chat-gpt' } });
    await waitFor(() => expect(localAgentsApi.setMachineAgentSignIn).toHaveBeenCalledWith('dev-1', 'codex', 'chat-gpt'));
  });

  it('shows the way an agent was chosen to sign in, and nothing to choose for an agent that needs no sign-in', async () => {
    const signIn = [{ id: 'oauth-personal', name: 'Log in with Google' }];
    renderPanel([machine({ agentsAt: '2026-10-15T12:00:00Z', agentSignIns: { antigravity: 'oauth-personal' }, agents: [
      { id: 'antigravity', title: 'Antigravity', state: 'ready', source: 'found', signIn },
      { id: 'goose', title: 'Goose', state: 'ready', source: 'found' },
    ] })]);
    expect((await screen.findByLabelText('How Antigravity signs in') as HTMLSelectElement).value).toBe('oauth-personal');
    expect(screen.queryByText(/Choose how Antigravity signs in/)).toBeNull();
    expect(screen.queryByLabelText('How Goose signs in')).toBeNull();
  });

  it('cannot install on a machine that is not connected', async () => {
    renderPanel([machine({ online: false, agentsAt: '2026-10-15T12:00:00Z', agents: [{ id: 'codex', title: 'Codex', state: 'needs-adapter', source: 'found', adapter: '@agentclientprotocol/codex-acp' }] })]);
    expect(await screen.findByRole('button', { name: 'Install Codex' })).toHaveProperty('disabled', true);
  });

  it('adds an agent by hand to the ones the machine already has', async () => {
    vi.mocked(localAgentsApi.setMachineAgents).mockResolvedValue(machine() as never);
    renderPanel([machine({ manualAgents: [{ id: 'goose', command: 'goose', args: ['acp'] }] })]);
    fireEvent.click(await screen.findByText(/add an agent by hand/i));
    fireEvent.change(screen.getByLabelText('Agent id'), { target: { value: 'antigravity' } });
    fireEvent.change(screen.getByLabelText('Agent name'), { target: { value: 'Antigravity' } });
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: '/opt/agy/agy_acp_server.par' } });
    fireEvent.change(screen.getByLabelText('Arguments'), { target: { value: '--uid=' } });
    fireEvent.click(screen.getByRole('button', { name: /add it/i }));
    await waitFor(() => expect(localAgentsApi.setMachineAgents).toHaveBeenCalledWith('dev-1', [
      { id: 'goose', command: 'goose', args: ['acp'] },
      { id: 'antigravity', title: 'Antigravity', command: '/opt/agy/agy_acp_server.par', args: ['--uid='] },
    ]));
  });

  it('says a machine\'s coding agents are not set up, why, and how to set them up, as the machine reported', async () => {
    renderPanel([machine({ agentsAt: '2026-10-15T12:00:00Z', agentsNotSetUp: 'the ACP registry could not be reached' })]);
    const said = await screen.findByText(/The coding agents are not set up/);
    expect(said.textContent).toBe('The coding agents are not set up: the ACP registry could not be reached. Running the command that adds My Laptop again sets them up.');
    expect(screen.queryByText('None found on this machine.')).toBeNull();
  });

  it('says a machine found no agents, once it has looked', async () => {
    renderPanel([machine({ agentsAt: '2026-10-15T12:00:00Z' })]);
    expect(await screen.findByText('None found on this machine.')).toBeDefined();
  });

  it('says on each machine whether its agent is up to date, failed to update and why, or is too old to update itself', async () => {
    renderPanel([
      machine({ id: 'a', name: 'desk', agentUpdate: { state: 'current', current: 'b'.repeat(64), running: 'b'.repeat(64) } }),
      machine({ id: 'b', name: 'laptop', agentUpdate: { state: 'failed', current: 'b'.repeat(64), running: 'a'.repeat(64), reason: 'npm ci failed: npm error network' } }),
      machine({ id: 'c', name: 'old box', agentUpdate: { state: 'too-old', current: 'b'.repeat(64) } }),
      machine({ id: 'd', name: 'fresh' }),
    ]);
    expect(await screen.findByText('Its agent is up to date.')).toBeDefined();
    expect(screen.getByText(/could not update itself: npm ci failed: npm error network\. It keeps running the agent it has/)).toBeDefined();
    expect(screen.getByText(/too old to update itself\. Run the command from My Machines on it again/)).toBeDefined();
    expect(screen.getAllByTestId('agent-update')).toHaveLength(3);
  });

  it('renders registered local agents with their online status', async () => {
    renderPanel([
      machine({ rootDir: '/home/me/work' }),
      machine({ id: 'dev-2', name: 'Old Desktop', rootDir: '/home/me/other', online: false, lastSeenAt: '2026-01-01T00:00:00Z' }),
    ]);

    await waitFor(() => expect(screen.getByText('My Laptop')).toBeDefined());
    expect(screen.getByText('Old Desktop')).toBeDefined();
    expect(screen.getByText(/last seen/i)).toBeDefined();
  });

  it('says in words whether each machine is online or offline', async () => {
    renderPanel([machine(), machine({ id: 'dev-2', name: 'Old Desktop', online: false })]);

    await waitFor(() => expect(screen.getByText('My Laptop')).toBeDefined());
    expect(screen.getByText('online')).toBeDefined();
    expect(screen.getByText('offline')).toBeDefined();
  });

  it('shows a machine\'s GPU whose driver is not installed, as its report says', async () => {
    renderPanel([machine({ gpus: [], gpuProblems: [], gpusWithoutDriver: [{ vendor: 'nvidia', device: 'GA102 [GeForce RTX 3090]', count: 1 }] })]);
    expect(await screen.findByText('GPUs: 1 × NVIDIA GA102 [GeForce RTX 3090], its driver is not installed')).toBeDefined();
  });

  it('shows each machine\'s GPUs and any problem reading them, as its report says', async () => {
    renderPanel([
      machine({ gpus: [{ vendor: 'nvidia', model: 'NVIDIA GeForce RTX 3090', memoryMiB: 24576, count: 2, runtime: true }], gpuProblems: ['the AMD kernel driver does not answer'] }),
      machine({ id: 'dev-2', name: 'Toolkit Missing', gpus: [{ vendor: 'nvidia', model: 'RTX 4090', memoryMiB: 24576, count: 1, runtime: false }] }),
    ]);

    await waitFor(() => expect(screen.getByText('My Laptop')).toBeDefined());
    expect(screen.getByText('GPUs: 2 × NVIDIA GeForce RTX 3090, 24 GiB each')).toBeDefined();
    expect(screen.getByText('GPUs could not be read: the AMD kernel driver does not answer')).toBeDefined();
    expect(screen.getByText('GPUs: 1 × RTX 4090, 24 GiB each, not usable yet: NVIDIA\'s CDI support is not installed')).toBeDefined();
  });

  it('badges an online device as raw access while its agent is one from before bubblewrap, which says neither', async () => {
    renderPanel([
      machine(),
    ]);

    await waitFor(() => expect(screen.getByText('My Laptop')).toBeDefined());
    expect(screen.getByText(/raw access/i)).toBeDefined();
    expect(screen.queryByText(/in bubblewrap/i)).toBeNull();
  });

  it('says a machine runs its agents and commands in bubblewrap once its own report does, and what that keeps from them', async () => {
    renderPanel([machine({ agentsConfined: true })]);
    const badge = await screen.findByText('in bubblewrap');
    expect(badge.getAttribute('title')).toBe('Coding agents and Koala\'s commands on this machine run inside bubblewrap: each writes only its own workspace, an agent\'s own sign-in folder and your build caches, reads the rest of your home but the places hidden below, and never reaches the machine\'s cluster');
    expect(screen.queryByText(/raw access/i)).toBeNull();
  });

  it('says a machine runs no agents, why, as the machine said it, and has it look again when asked', async () => {
    const why = 'bubblewrap is not installed here, and coding agents run only inside it. Install it with: sudo dnf install -y bubblewrap';
    const manualAgents = [{ id: 'mine', command: '/opt/mine', args: [] }];
    vi.mocked(localAgentsApi.setMachineAgents).mockResolvedValue(machine() as never);
    renderPanel([machine({ agentsRefused: why, manualAgents, agents: [{ id: 'gemini', title: 'Gemini CLI', state: 'refused', source: 'found', reason: why }] })]);
    const said = await screen.findByRole('alert');
    expect(said.textContent).toContain(`My Laptop runs no coding agents and no commands for Koala: ${why}`);
    expect(screen.getAllByText(new RegExp('sudo dnf install'))).toHaveLength(1);
    expect(screen.getByText('refused')).toBeDefined();
    expect(screen.queryByText(/raw access/i)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(localAgentsApi.setMachineAgents).toHaveBeenCalledWith('dev-1', manualAgents));
  });

  it('adds an agent by hand with the folder it signs in from', async () => {
    vi.mocked(localAgentsApi.setMachineAgents).mockResolvedValue(machine() as never);
    renderPanel([machine()]);
    fireEvent.click(await screen.findByText(/add an agent by hand/i));
    fireEvent.change(screen.getByLabelText('Agent id'), { target: { value: 'mine' } });
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: '/opt/mine' } });
    fireEvent.change(screen.getByLabelText('Sign-in folder'), { target: { value: '~/.mine' } });
    expect(screen.getByText('Name the folder that keeps its sign-in if it has one: the agent may write there, and no other agent sees it.')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: /add it/i }));
    await waitFor(() => expect(localAgentsApi.setMachineAgents).toHaveBeenCalledWith('dev-1', [{ id: 'mine', command: '/opt/mine', args: [], signInFolder: '~/.mine' }]));
  });

  const REACH = { hidden: ['~/.ssh, except known_hosts, allowed_signers and *.pub', '~/clients'], writable: ['~/.npm'] };

  it('shows what of the home is hidden and what may be written on each machine, as the machine said it, and that a secret kept anywhere else can be read', async () => {
    renderPanel([machine({ agentsConfined: true, agentsReach: REACH, hiddenFolders: ['~/clients'] })]);
    fireEvent.click(await screen.findByRole('button', { name: 'What agents reach in your home' }));
    const items = (list: string) => within(screen.getByRole('list', { name: list })).getAllByRole('listitem').map((item) => item.textContent);
    expect(items('Hidden')).toEqual(REACH.hidden);
    expect(items('Writable')).toEqual(REACH.writable);
    expect(items('Folders you hid')).toEqual(['~/clients']);
    expect(screen.getByText(/A secret kept anywhere else can be read, such as a token in a shell startup file or in another project\./)).toBeDefined();
  });

  it('says when there is no build cache to write in, and when a machine has not said what it hides', async () => {
    renderPanel([machine({ agentsConfined: true, agentsReach: { hidden: ['~/.ssh'], writable: [] } }), machine({ id: 'dev-2', name: 'Older' })]);
    const [first, second] = await screen.findAllByRole('button', { name: 'What agents reach in your home' });
    fireEvent.click(first!);
    expect(screen.getByText(/There are no build caches here to write in/)).toBeDefined();
    fireEvent.click(second!);
    expect(screen.getByText('Older has not said yet what it hides and what may be written there.')).toBeDefined();
  });

  it('hides one more folder and shows one again, sending the whole list, and says when it takes effect', async () => {
    vi.mocked(localAgentsApi.setHiddenFolders).mockResolvedValue({} as never);
    renderPanel([machine({ agentsConfined: true, agentsReach: REACH, hiddenFolders: ['~/clients'] })]);
    fireEvent.click(await screen.findByRole('button', { name: 'What agents reach in your home' }));
    expect(screen.getByText(/takes effect the next time an agent or command starts/)).toBeDefined();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Hide it' }).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Folder to hide'), { target: { value: ' ~/Private ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Hide it' }));
    await waitFor(() => expect(localAgentsApi.setHiddenFolders).toHaveBeenCalledWith('dev-1', ['~/clients', '~/Private']));
    await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>('Folder to hide').value).toBe(''));
    fireEvent.click(screen.getByRole('button', { name: 'Stop hiding ~/clients' }));
    await waitFor(() => expect(localAgentsApi.setHiddenFolders).toHaveBeenLastCalledWith('dev-1', []));
  });

  it('says why a folder could not be hidden, keeping what was typed', async () => {
    vi.mocked(localAgentsApi.setHiddenFolders).mockRejectedValue(new Error('/usr cannot be hidden: every program on the machine needs it'));
    renderPanel([machine({ agentsConfined: true, agentsReach: REACH })]);
    fireEvent.click(await screen.findByRole('button', { name: 'What agents reach in your home' }));
    fireEvent.change(screen.getByLabelText('Folder to hide'), { target: { value: '/usr' } });
    fireEvent.click(screen.getByRole('button', { name: 'Hide it' }));
    expect(await screen.findByText('/usr cannot be hidden: every program on the machine needs it')).toBeDefined();
    expect(screen.getByLabelText<HTMLInputElement>('Folder to hide').value).toBe('/usr');
  });

  it('shows no mode badge for an offline device', async () => {
    renderPanel([
      machine({ online: false }),
    ]);

    await waitFor(() => expect(screen.getByText('My Laptop')).toBeDefined());
    expect(screen.queryByText(/isolated/i)).toBeNull();
    expect(screen.queryByText(/raw access/i)).toBeNull();
  });

  it('lists downloaded models with human-readable sizes and total, blocks removing one in use, and confirms before removing an unused model', async () => {
    vi.mocked(localAgentsApi.listLocalAgentDevices).mockResolvedValue([machine()] as never);
    vi.mocked(localAgentsApi.listMachineModels).mockResolvedValue({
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
    });
    vi.mocked(localAgentsApi.removeMachineModel).mockResolvedValue({ removed: true });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><MyMachines /></QueryClientProvider>);

    expect(await screen.findByText('amd-qwen3-8-27b')).toBeDefined();
    expect(screen.getByText('qwen-0-5b')).toBeDefined();
    expect(screen.getByText('19 GB')).toBeDefined();
    expect(screen.getByText('954 MB')).toBeDefined();
    expect(screen.getByText('20 GB total')).toBeDefined();
    expect(screen.getByText('partial')).toBeDefined();
    expect(screen.getByText(/in use by qwen-main/i)).toBeDefined();

    const removeInUse = screen.getByRole('button', { name: 'Remove amd-qwen3-8-27b' });
    expect(removeInUse).toHaveProperty('disabled', true);

    fireEvent.click(screen.getByRole('button', { name: 'Remove qwen-0-5b' }));
    expect(localAgentsApi.removeMachineModel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
    expect(screen.queryByTestId('confirm-delete')).toBeNull();
    expect(localAgentsApi.removeMachineModel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Remove qwen-0-5b' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove model' }));
    await waitFor(() => expect(localAgentsApi.removeMachineModel).toHaveBeenCalledWith('dev-1', 'vllm-model-cache', 'qwen-0-5b'));
  });

  it('refreshes downloaded models live when a machine reports a change or all machines are invalidated', async () => {
    vi.mocked(localAgentsApi.listLocalAgentDevices).mockResolvedValue([machine()] as never);
    vi.mocked(localAgentsApi.listMachineModels).mockResolvedValue({ totalBytes: 0, models: [] });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><MyMachines /></QueryClientProvider>);

    expect(await screen.findByText('No downloaded models on this machine.')).toBeDefined();

    vi.mocked(localAgentsApi.listMachineModels).mockResolvedValue({
      totalBytes: 1_000_000_000,
      models: [{ cache: 'vllm-model-cache', folder: 'fresh-model', sizeBytes: 1_000_000_000, complete: true, usedBy: [] }],
    });
    handlers.get(MACHINE_MODELS_CHANGED)!({ deviceId: 'dev-1' });
    expect(await screen.findByText('fresh-model')).toBeDefined();

    vi.mocked(localAgentsApi.listMachineModels).mockResolvedValue({
      totalBytes: 2_000_000_000,
      models: [{ cache: 'vllm-model-cache', folder: 'second-model', sizeBytes: 2_000_000_000, complete: true, usedBy: [] }],
    });
    handlers.get(MACHINE_MODELS_CHANGED)!({});
    expect(await screen.findByText('second-model')).toBeDefined();
  });

  it('says it could not read the machines rather than showing none, and shows them once Try again reads them', async () => {
    vi.mocked(localAgentsApi.listLocalAgentDevices).mockRejectedValueOnce(new Error('Request failed with status code 500')).mockResolvedValue([machine()] as never);
    vi.mocked(localAgentsApi.listMachineModels).mockResolvedValue({ models: [], totalBytes: 0 });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><MyMachines /></QueryClientProvider>);
    const notice = await screen.findByRole('alert');
    expect(notice.textContent).toBe('Koala could not read its machines: Request failed with status code 500Try again');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('My Laptop')).toBeDefined();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says it could not read a machine\'s downloaded models, and lists them once Try again reads them', async () => {
    vi.mocked(localAgentsApi.listLocalAgentDevices).mockResolvedValue([machine()] as never);
    vi.mocked(localAgentsApi.listMachineModels).mockRejectedValueOnce(new Error('Request failed with status code 502')).mockResolvedValue({
      totalBytes: 512,
      models: [{ cache: 'tabbyapi-model-cache', folder: 'exl2-tiny', sizeBytes: 512, complete: true, usedBy: [] }],
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><MyMachines /></QueryClientProvider>);
    const notice = await screen.findByRole('alert');
    expect(notice.textContent).toBe('Koala could not read its downloaded models on My Laptop: Request failed with status code 502Try again');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('exl2-tiny')).toBeDefined();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says downloaded models cannot be read when a machine is offline, and surfaces removal errors clearly', async () => {
    vi.mocked(localAgentsApi.listLocalAgentDevices).mockResolvedValue([
      machine({ id: 'dev-off', name: 'Off Box', online: false }),
      machine({ id: 'dev-on', name: 'On Box', online: true }),
    ] as never);
    vi.mocked(localAgentsApi.listMachineModels).mockResolvedValue({
      totalBytes: 512,
      models: [{ cache: 'tabbyapi-model-cache', folder: 'exl2-tiny', sizeBytes: 512, complete: true, usedBy: [] }],
    });
    vi.mocked(localAgentsApi.removeMachineModel).mockRejectedValue({ response: { data: { error: 'permission denied removing exl2-tiny' } } });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><MyMachines /></QueryClientProvider>);

    expect(await screen.findByText(/Offline — connect this machine to inspect or remove downloaded models/i)).toBeDefined();
    expect(await screen.findByText('exl2-tiny')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Remove exl2-tiny' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove model' }));
    expect(await screen.findByText(/permission denied removing exl2-tiny/)).toBeDefined();
  });
});
