import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type ReactNode } from 'react';
import ChatSurface from './ChatSurface.js';
import * as chatPackApi from '../api/chat-pack.js';
import * as engineApi from '../api/engine.js';
import * as autoModeApi from '../api/auto-mode';
import { useLiveTurnsStore, conversationTurnKey } from '../stores/live-turns.js';
import { useAskedStore } from '../stores/asked';
import { useSoughtStore } from '../stores/sought';
import { type EngineEvent } from '../api/engine.js';
import { TURN_LOG_CHANNEL } from '../api/turns';
import type { TurnLogEntry } from '../types/turns';
import * as groveApi from '../../projects/api/grove';
import * as plansApi from '../../projects/api/plans';
import { planKeys } from '../../projects/api/plans';
import * as channelApi from '../../projects/api/project-channel.js';
import * as projectsApi from '../../projects/api/projects.js';
import * as designsApi from '../../projects/api/designs';
import * as filesApi from '../../files/api/files';
import * as modelsApi from '../../models/api';
import * as agentsApi from '../api/agents';
import * as mcpApi from '../api/mcp';
import { saysItCouldNotRead } from '../../../test/read-failed';
import * as secretRequestsApi from '../../projects/api/secret-requests';
import * as egressApi from '../../infrastructure/api/egress';
import * as accessApi from '../../infrastructure/api/cluster-access';
import * as actionsApi from '../api/actions';
import { useShellStore } from '../../platform';
import { useTypingStore } from '../../projects/stores/typing';
import { connectionFollowers, saidNow } from '../../../test/socket-events';

vi.mock('../api/chat-pack', async (orig) => ({
  ...(await orig<typeof chatPackApi>()),
  createChatConversation: vi.fn((await orig<typeof chatPackApi>()).createChatConversation),
  listChatConversations: vi.fn().mockResolvedValue([]),
  deleteChatConversation: vi.fn().mockResolvedValue(undefined),
  getChatConversation: vi.fn().mockImplementation(async (id: string) => ({
    id,
    title: 'Test Conversation',
    messages: [],
  })),
  patchChatConversation: vi.fn().mockResolvedValue({ id: 'c1', title: 'Test Conversation', messages: [] }),
  getConversationContext: vi.fn().mockResolvedValue({ given: {}, text: '' }),
  reactToMessage: vi.fn(),
  unreactToMessage: vi.fn(),
  editMessage: vi.fn(),
  deleteMessage: vi.fn(),
  markRoomRead: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../api/mcp', async (orig) => ({
  ...(await orig<typeof import('../api/mcp')>()),
  listMcpServers: vi.fn().mockResolvedValue([]),
  listMcpRequests: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../projects/api/secret-requests', async (orig) => ({
  ...(await orig<typeof secretRequestsApi>()),
  listConversationSecretRequests: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../infrastructure/api/egress', async (orig) => ({
  ...(await orig<typeof egressApi>()),
  listEgressRequests: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../infrastructure/api/cluster-access', async (orig) => ({
  ...(await orig<typeof accessApi>()),
  listAccessRequests: vi.fn().mockResolvedValue([]),
}));
vi.mock('../api/actions', async (orig) => ({
  ...(await orig<typeof actionsApi>()),
  listConversationActions: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../files/api/files', async (orig) => ({
  ...(await orig<typeof filesApi>()),
  listStoredFiles: vi.fn().mockResolvedValue([{ name: 'notes.txt', path: 'notes.txt', type: 'file', size: 4 }]),
  uploadStoredFile: vi.fn(),
  listOwnGifs: vi.fn(),
  postOwnGif: vi.fn(),
}));

vi.mock('../api/auto-mode', async (orig) => ({
  ...(await orig<typeof import('../api/auto-mode')>()),
  setConversationAutoMode: vi.fn(async (_id: string, on: boolean) => on),
}));
vi.mock('../../projects/api/plans', async (orig) => ({
  ...(await orig<typeof plansApi>()),
  listPlans: vi.fn().mockResolvedValue([]),
}));

vi.mock('../../projects/api/projects', async (orig) => ({
  ...(await orig<typeof import('../../projects/api/projects.js')>()),
  listProjects: vi.fn().mockResolvedValue([]),
}));

vi.mock('../../projects/api/designs', async (orig) => ({ ...(await orig<typeof designsApi>()), getDesigns: vi.fn().mockResolvedValue([]), getDesignPages: vi.fn() }));

vi.mock('../../projects/api/project-channel', async (orig) => ({
  ...(await orig<typeof import('../../projects/api/project-channel.js')>()),
  postChannelMessage: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../models/api', async (orig) => ({
  ...(await orig<typeof import('../../models/api.js')>()),
  listModels: vi.fn().mockResolvedValue([
    { id: 'm1', name: 'First', source: 'endpoint', model: 'm1-model', sourceLabel: 'Primary' },
    { id: 'm2', name: 'Second', source: 'endpoint', model: 'm2-model', sourceLabel: 'Secondary' },
  ] as never),
  useDefaultModel: vi.fn(),
}));

vi.mock('../api/agents', async (orig) => ({
  ...(await orig<typeof import('../api/agents.js')>()),
  listAgents: vi.fn().mockResolvedValue([
    {
      slug: 'koala', ownerId: undefined, name: 'Koala', description: 'The default conversationalist.',
      version: '1', prompt: '', guidance: '', returns: '', failures: [], procedure: 'procedure: tool-rounds',
      tools: [], agents: [], environment: { terminal: false, filesystem: false, egress: false, git: false, workspace: false, languages: [] },
      model: undefined, mine: false,
    },
    {
      slug: 'heron', ownerId: 'u-1', name: 'Heron', description: 'Does careful ground-truth writes.',
      version: '2', prompt: '', guidance: 'Always check before writing.', returns: '', failures: [], procedure: 'procedure: tool-rounds',
      tools: ['read', 'write'], agents: [], environment: { terminal: true, filesystem: true, egress: false, git: true, workspace: true, languages: ['bash'] },
      model: { endpointId: 'm2' }, mine: true,
    },
  ] as never),
}));

vi.mock('../../projects/api/grove', async (orig) => ({
  ...(await orig<typeof import('../../projects/api/grove.js')>()),
  updateTreeType: vi.fn().mockResolvedValue({ id: 'type-1' }),
  listTrees: vi.fn().mockResolvedValue([{ id: 't-1', name: 'Tree 1', type: 'type-1' }]),
  listLeaves: vi.fn().mockResolvedValue([]),
  listTreeTypes: vi.fn().mockResolvedValue([{
    id: 'type-1',
    label: 'Type 1',
    summary: 'Type summary',
    doneMeans: 'done',
    language: 'node',
    produces: 'service',
    files: [],
  }]),
}));

const { socketHandlers, turnLog } = vi.hoisted(() => ({
  socketHandlers: new Map<string, (event: unknown) => void>(),
  turnLog: [] as { turnId: string; seq: number; events: unknown[]; at: string }[],
}));

vi.mock('../api/turns', async (orig) => ({
  ...(await orig<typeof import('../api/turns')>()),
  readTurn: vi.fn(async (turnId: string, after: number) => turnLog.filter((entry) => entry.turnId === turnId && entry.seq > after)),
}));

vi.mock('../../platform/stores/socket.js', async () => {
  const { sayNow, followConnection } = await import('../../../test/socket-events');
  return {
    useSocketEvent: (channel: string, handler: (event: unknown) => void) => {
      socketHandlers.set(channel, handler);
    },
    getSocket: () => ({ emit: () => undefined }),
    sayNow,
    followConnection,
  };
});

const { machineDevices, machinesRead } = vi.hoisted(() => ({ machineDevices: [] as unknown[], machinesRead: { error: undefined as Error | undefined, refetch: async (): Promise<unknown> => undefined } }));

vi.mock('../../machines/api', async (orig) => {
  const { machineChoiceLabel } = await import('../../machines/lib/machine-rows');
  return {
    ...(await orig<typeof import('../../machines/api')>()),
    useMachineChoiceLabel: (id: string | null | undefined) => (machinesRead.error
      ? { label: undefined, unread: id?.startsWith('machine:') ? { what: 'machines', error: machinesRead.error, retry: () => { void machinesRead.refetch(); } } : undefined }
      : { label: machineChoiceLabel(id, machineDevices as never), unread: undefined }),
  };
});

vi.mock('../api/engine.js', async (orig) => ({
  ...(await orig<typeof import('../api/engine.js')>()),
  chatModelOf: vi.fn(),
  startRun: vi.fn(),
  cancelRun: vi.fn().mockResolvedValue({ ok: true }),
  approveRunCall: vi.fn().mockResolvedValue({ ok: true }),
}));

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});

function renderWithProviders(ui: ReactNode) {
  return render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
}

let runs = 0;
let RUN_ID = 'run-1';
const AT = '2025-01-01T00:00:00.000Z';

type EventSeed = { type: string } & Record<string, unknown>;

function deliver(turnId: string, event: EngineEvent, announce = true) {
  const entry: TurnLogEntry = { turnId, seq: turnLog.filter((one) => one.turnId === turnId).length + 1, events: [event], at: AT };
  turnLog.push(entry as never);
  if (announce) socketHandlers.get(TURN_LOG_CHANNEL)?.(entry);
}

function emit(...seeds: EventSeed[]) {
  for (const seed of seeds) {
    deliver(RUN_ID, { runId: RUN_ID, at: AT, ...(seed as object) } as EngineEvent);
  }
}

async function waitForRunStarted() {
  await waitFor(() => expect(engineApi.startRun).toHaveBeenCalledTimes(1));
}

beforeEach(() => {
  vi.clearAllMocks();
  socketHandlers.clear();
  turnLog.length = 0;
  runs += 1;
  RUN_ID = `run-${runs}`;
  queryClient.clear();
  useLiveTurnsStore.setState({ turns: {} });
  machineDevices.length = 0;
  machinesRead.error = undefined;
  useShellStore.getState().setUser({ id: 'ann', email: 'ann@example.com', permissions: { use: true } });
  vi.mocked(engineApi.chatModelOf).mockImplementation(async (_agent: string, modelId?: string | null) => (modelId ? { modelId } : { problem: 'No models available.' }));
  vi.mocked(modelsApi.useDefaultModel).mockReturnValue({ data: { defaultModelId: null, globalModelOverride: false }, isError: false, error: null, refetch: async () => undefined } as never);
  vi.mocked(engineApi.startRun).mockImplementation(async () => ({ runId: RUN_ID, agentSlug: 'koala', loopId: 'koala-chat' }) as never);
  vi.mocked(engineApi.cancelRun).mockResolvedValue({ ok: true } as never);
  vi.mocked(engineApi.approveRunCall).mockResolvedValue({ ok: true } as never);
  vi.mocked(chatPackApi.getChatConversation).mockImplementation(async (id: string) => ({
    id,
    title: 'Test Conversation',
    messages: [],
  }) as never);
  vi.mocked(chatPackApi.getConversationContext).mockResolvedValue({ given: {}, text: '' });
  vi.mocked(plansApi.listPlans).mockResolvedValue([]);
  vi.mocked(projectsApi.listProjects).mockResolvedValue([]);
  localStorage.clear();
});

describe('reactions, and changing or deleting a message, in a room', () => {
  const room = (over: Record<string, unknown> = {}) => vi.mocked(chatPackApi.getChatConversation).mockResolvedValue({
    id: 'channel-p1',
    title: 'Shop',
    messages: [
      { id: 'm-ann', role: 'user', content: 'ship it friday', at: '2026-10-11T17:59:00.000Z', authorName: 'ann@example.com', reactions: [{ emoji: '👍', count: 1, mine: false, names: ['ann@example.com'] }] },
      { id: 'm-bo', role: 'user', content: 'looks good', at: '2026-10-11T18:00:00.000Z', ...over },
      { id: 'm-koala', role: 'assistant', content: 'Slot a.', at: '2026-10-11T18:00:05.000Z', runId: 'run-old' },
    ],
  } as never);
  const asBo = (can: string[]) => {
    useShellStore.getState().setUser({ id: 'bo', email: 'bo@example.com', permissions: { use: false } });
    vi.mocked(projectsApi.listProjects).mockResolvedValue([{ id: 'p1', name: 'Shop', can }] as never);
  };
  const row = async (words: string) => (await screen.findByText(words)).closest('[data-testid="chat-message"]') as HTMLElement;

  beforeEach(() => {
    for (const call of [chatPackApi.reactToMessage, chatPackApi.unreactToMessage, chatPackApi.editMessage, chatPackApi.deleteMessage]) vi.mocked(call).mockResolvedValue(undefined);
  });

  it('adds the reader\'s reaction to one already there and through the picker, and reads the room again', async () => {
    asBo(['message', 'ask']);
    room();
    renderWithProviders(<ChatSurface conversationId="channel-p1" channel hideSidebar binding={{ projectId: 'p1' }} />);
    fireEvent.click(within(await row('ship it friday')).getByRole('button', { name: '👍 1' }));
    await waitFor(() => expect(chatPackApi.reactToMessage).toHaveBeenCalledWith('channel-p1', 'm-ann', '👍'));
    const reads = vi.mocked(chatPackApi.getChatConversation).mock.calls.length;
    fireEvent.click(within(await row('Slot a.')).getByRole('button', { name: 'Add a reaction' }));
    fireEvent.click(screen.getByRole('button', { name: '🎉' }));
    await waitFor(() => expect(chatPackApi.reactToMessage).toHaveBeenCalledWith('channel-p1', 'm-koala', '🎉'));
    await waitFor(() => expect(vi.mocked(chatPackApi.getChatConversation).mock.calls.length).toBeGreaterThan(reads));
  });

  it('takes the reader\'s own reaction away', async () => {
    asBo(['message']);
    vi.mocked(chatPackApi.getChatConversation).mockResolvedValue({ id: 'channel-p1', title: 'Shop', messages: [{ id: 'm-ann', role: 'user', content: 'ship it friday', authorName: 'ann@example.com', reactions: [{ emoji: '👍', count: 2, mine: true, names: ['ann@example.com'] }] }] } as never);
    renderWithProviders(<ChatSurface conversationId="channel-p1" channel hideSidebar binding={{ projectId: 'p1' }} />);
    fireEvent.click(await screen.findByRole('button', { name: '👍 2' }));
    await waitFor(() => expect(chatPackApi.unreactToMessage).toHaveBeenCalledWith('channel-p1', 'm-ann', '👍'));
  });

  it('changes and deletes the reader\'s own message, and offers neither on anyone else\'s', async () => {
    asBo(['message']);
    room();
    renderWithProviders(<ChatSurface conversationId="channel-p1" channel hideSidebar binding={{ projectId: 'p1' }} />);
    const mine = await row('looks good');
    expect(within(await row('ship it friday')).queryByRole('button', { name: 'Edit message' })).toBeNull();
    expect(within(await row('Slot a.')).queryByRole('button', { name: 'Delete message' })).toBeNull();
    fireEvent.click(within(mine).getByRole('button', { name: 'Edit message' }));
    fireEvent.change(within(mine).getByRole('textbox', { name: 'Your message' }), { target: { value: 'looks great' } });
    fireEvent.click(within(mine).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(chatPackApi.editMessage).toHaveBeenCalledWith('channel-p1', 'm-bo', 'looks great'));
    fireEvent.click(within(mine).getByRole('button', { name: 'Delete message' }));
    fireEvent.click(within(mine).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(chatPackApi.deleteMessage).toHaveBeenCalledWith('channel-p1', 'm-bo'));
  });

  it('says why when the server refuses a change', async () => {
    asBo(['message']);
    room();
    vi.mocked(chatPackApi.reactToMessage).mockRejectedValue(Object.assign(new Error('Request failed with status code 409'), { response: { data: { error: 'That message was deleted.' } } }));
    renderWithProviders(<ChatSurface conversationId="channel-p1" channel hideSidebar binding={{ projectId: 'p1' }} />);
    fireEvent.click(within(await row('ship it friday')).getByRole('button', { name: '👍 1' }));
    expect(await screen.findByText('That did not change the message: That message was deleted.')).toBeInTheDocument();
  });

  it('shows the reactions, and nothing to press, to someone whose role does not let them write', async () => {
    asBo(['ask']);
    room();
    renderWithProviders(<ChatSurface conversationId="channel-p1" channel hideSidebar binding={{ projectId: 'p1' }} />);
    expect(within(await row('ship it friday')).getByText('👍 1')).toBeInTheDocument();
    await waitFor(() => expect(projectsApi.listProjects).toHaveBeenCalled());
    for (const name of ['👍 1', 'Add a reaction', 'Edit message', 'Delete message']) expect(screen.queryByRole('button', { name })).toBeNull();
  });

  it('reads the room again when someone there reacts to, changes or deletes a message', async () => {
    room();
    renderWithProviders(<ChatSurface conversationId="channel-p1" channel hideSidebar />);
    await screen.findByText('looks good');
    room({ content: '', deletedAt: '2026-10-11T18:05:00.000Z' });
    act(() => { socketHandlers.get('message-changed')?.({ conversationId: 'channel-p1' }); });
    expect(await screen.findByText('This message was deleted.')).toBeInTheDocument();
    expect(screen.queryByText('looks good')).toBeNull();
  });

  it('does the same in the owner\'s own chat with Koala', async () => {
    vi.mocked(chatPackApi.getChatConversation).mockResolvedValue({ id: 'c1', title: 'Chat', messages: [
      { id: 'q', role: 'user', content: 'whats left', at: '2026-10-11T18:00:00.000Z', runId: 'r1' },
      { id: 'a', role: 'assistant', content: 'Two stories.', at: '2026-10-11T18:00:05.000Z', runId: 'r1' },
    ] } as never);
    renderWithProviders(<ChatSurface conversationId="c1" />);
    fireEvent.click(within(await row('Two stories.')).getByRole('button', { name: 'Add a reaction' }));
    fireEvent.click(screen.getByRole('button', { name: '👍' }));
    await waitFor(() => expect(chatPackApi.reactToMessage).toHaveBeenCalledWith('c1', 'a', '👍'));
    expect(within(await row('whats left')).getByRole('button', { name: 'Edit message' })).toBeInTheDocument();
  });
});

describe('ChatSurface in a channel', () => {
  const NOTE_AT = '2026-10-11T17:59:09.231Z';
  const channelThread = () => vi.mocked(chatPackApi.getChatConversation).mockResolvedValue({
    id: 'channel-p1',
    title: 'Shop',
    messages: [
      { role: 'user', content: 'a note for the team', at: NOTE_AT },
      { role: 'user', content: '@koala what is live?', at: '2026-10-11T18:00:00.000Z', runId: 'run-old' },
      { role: 'assistant', content: 'Slot a.', at: '2026-10-11T18:00:05.000Z', runId: 'run-old' },
    ],
  } as never);

  it('says so when whether its turn still runs cannot be told', async () => {
    vi.mocked(chatPackApi.getChatConversation).mockResolvedValue({
      id: 'c-unknown',
      title: 'Shop',
      messages: [{ role: 'user', content: 'still there?', at: NOTE_AT, runId: 'run-live' }],
      liveTurn: { runId: 'run-live', startedAt: NOTE_AT, unknown: 'Koala can\'t tell whether this turn still runs: Temporal isn\'t answering since 10:02 UTC: it refused the connection (ECONNREFUSED)' },
    } as never);
    renderWithProviders(<ChatSurface conversationId="c-unknown" hideSidebar />);
    expect(await screen.findByText('Koala can\'t tell whether this turn still runs: Temporal isn\'t answering since 10:02 UTC: it refused the connection (ECONNREFUSED)')).toBeInTheDocument();
  });

  it('shows someone on the project who may not write in it the channel to read, asking nothing that is its owner\'s', async () => {
    useShellStore.getState().setUser({ id: 'bo', email: 'bo@example.com', permissions: { use: false } });
    vi.mocked(projectsApi.listProjects).mockResolvedValue([{ id: 'p1', name: 'Shop', can: [] }]);
    channelThread();
    renderWithProviders(<ChatSurface conversationId="channel-p1" channel hideSidebar binding={{ projectId: 'p1' }} />);
    expect(await screen.findByText('a note for the team')).toBeInTheDocument();
    expect(screen.getByText('Slot a.')).toBeInTheDocument();
    await waitFor(() => expect(projectsApi.listProjects).toHaveBeenCalled());
    expect(screen.queryByPlaceholderText(/post to the channel/i)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ask Koala' })).toBeNull();
    for (const owners of [chatPackApi.listChatConversations, chatPackApi.getConversationContext, chatPackApi.patchChatConversation, agentsApi.listAgents, modelsApi.listModels, plansApi.listPlans, mcpApi.listMcpServers, mcpApi.listMcpRequests]) {
      expect(vi.mocked(owners)).not.toHaveBeenCalled();
    }
  });

  it('lets a collaborator write in the channel and ask Koala there, with none of the owner\'s pickers and asking nothing that is the owner\'s', async () => {
    useShellStore.getState().setUser({ id: 'bo', email: 'bo@example.com', permissions: { use: false } });
    vi.mocked(projectsApi.listProjects).mockResolvedValue([{ id: 'p1', name: 'Shop', can: ['message', 'ask'] }]);
    channelThread();
    renderWithProviders(<ChatSurface conversationId="channel-p1" channel hideSidebar binding={{ projectId: 'p1' }} />);
    expect(await screen.findByPlaceholderText(/post to the channel/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send message' })).toBeInTheDocument();
    expect(screen.queryByText('Model')).toBeNull();
    expect(screen.queryByRole('switch', { name: /auto mode/i })).toBeNull();
    for (const owners of [chatPackApi.listChatConversations, chatPackApi.getConversationContext, chatPackApi.patchChatConversation, agentsApi.listAgents, modelsApi.listModels, mcpApi.listMcpServers, mcpApi.listMcpRequests]) {
      expect(vi.mocked(owners)).not.toHaveBeenCalled();
    }
  });

  describe('a design Koala showed in the room', () => {
    const version = { number: 1, by: 'Koala', at: '2026-10-11T18:00:04.000Z', pages: ['Sign in'] };
    const design = { id: 'd1', title: 'Portal colours', conversationId: 'channel-p1', room: 'general', roomTitle: '# general', stands: 'waiting' as const, createdAt: version.at, updatedAt: version.at, options: [{ id: 'o1', name: 'Green', versions: [version] }] };
    afterEach(() => { vi.mocked(designsApi.getDesigns).mockResolvedValue([]); });
    const inRoom = async (can: string[]) => {
      useShellStore.getState().setUser({ id: 'bo', email: 'bo@example.com', permissions: { use: false } });
      vi.mocked(projectsApi.listProjects).mockResolvedValue([{ id: 'p1', name: 'Shop', can }] as never);
      channelThread();
      renderWithProviders(<ChatSurface conversationId="channel-p1" channel hideSidebar binding={{ projectId: 'p1' }} />);
      return screen.findByTestId('design-card');
    };

    it('stands where it was shown for everyone in the room, and one shown elsewhere does not', async () => {
      vi.mocked(designsApi.getDesigns).mockResolvedValue([design, { ...design, id: 'd2', title: 'Elsewhere', conversationId: 'c9' }]);
      const card = await inRoom([]);
      expect(screen.getAllByTestId('design-card')).toHaveLength(1);
      expect(screen.getByText('@koala what is live?').compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(card.compareDocumentPosition(screen.getByText('Slot a.')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(within(card).queryByRole('button', { name: 'Ask for a change' })).toBeNull();
      expect(within(card).queryByRole('button', { name: 'Approve this design' })).toBeNull();
    });

    it('is approved by whoever\'s role may, and a change to it is asked of Koala in this room', async () => {
      vi.mocked(designsApi.getDesigns).mockResolvedValue([design]);
      const card = await inRoom(['message', 'ask', 'approve-designs']);
      expect(await within(card).findByRole('button', { name: 'Approve this design' })).toBeEnabled();
      vi.mocked(engineApi.startRun).mockClear();
      fireEvent.click(within(card).getByRole('button', { name: 'Ask for a change' }));
      fireEvent.change(within(card).getByRole('textbox', { name: 'What should change?' }), { target: { value: 'darker' } });
      fireEvent.click(within(card).getByRole('button', { name: 'Ask Koala' }));
      await waitFor(() => expect(engineApi.startRun).toHaveBeenCalledWith(expect.objectContaining({ conversationId: 'channel-p1', message: 'Change the design “Portal colours” (design d1): darker' })));
    });

    it('stays open, on the page being looked at, when somebody adds a version and its card moves down the talk', async () => {
      vi.mocked(designsApi.getDesigns).mockResolvedValue([design]);
      vi.mocked(designsApi.getDesignPages).mockResolvedValue([{ name: 'Sign in', html: '<h1>One</h1>' }, { name: 'Orders', html: '<h1>Two</h1>' }]);
      const card = await inRoom(['message']);
      fireEvent.click(within(card).getByRole('button', { name: 'Open Green' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Next page' }));
      vi.mocked(designsApi.getDesigns).mockResolvedValue([{ ...design, updatedAt: '2026-12-29T18:00:00.000Z', options: [{ ...design.options[0]!, versions: [version, { ...version, number: 2, by: 'cy@example.com' }] }] }]);
      await queryClient.invalidateQueries({ queryKey: designsApi.designKeys.all() });
      expect(await screen.findByText('Green, version 2')).toBeInTheDocument();
      expect(within(screen.getByRole('dialog', { name: 'Portal colours' })).getByText('page 2 of 2: Orders')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Edit' })).toBeEnabled();
      fireEvent.click(within(screen.getByRole('dialog', { name: 'Portal colours' })).getByRole('button', { name: 'Close' }));
      expect(screen.queryByRole('dialog', { name: 'Portal colours' })).toBeNull();
      expect(screen.getByTestId('design-card')).toBeInTheDocument();
    });

    it('says so when the designs could not be read', async () => {
      vi.mocked(designsApi.getDesigns).mockRejectedValueOnce(new Error('Request failed with status code 502')).mockResolvedValue([design]);
      vi.mocked(projectsApi.listProjects).mockResolvedValue([{ id: 'p1', name: 'Shop', can: [] }] as never);
      useShellStore.getState().setUser({ id: 'bo', email: 'bo@example.com', permissions: { use: false } });
      channelThread();
      renderWithProviders(<ChatSurface conversationId="channel-p1" channel hideSidebar binding={{ projectId: 'p1' }} />);
      await saysItCouldNotRead('designs', 'Request failed with status code 502', () => screen.findByTestId('design-card'));
    });
  });

  it('tells someone who may only read an empty channel what lands there, not to write in it', async () => {
    useShellStore.getState().setUser({ id: 'bo', email: 'bo@example.com', permissions: { use: false } });
    renderWithProviders(<ChatSurface conversationId="channel-empty" channel hideSidebar binding={{ projectId: 'p1' }} />);
    expect(await screen.findByText('What happens to the project lands here: previews to look at, releases, trees that finish.')).toBeInTheDocument();
    expect(screen.queryByText(/Write here/)).toBeNull();
  });

  it('keeps the conversation\'s picks once when the Koala refuses them, and says it could not', async () => {
    vi.mocked(chatPackApi.patchChatConversation).mockRejectedValue({ response: { status: 403, data: { error: 'Only the owner of this Koala uses it beyond the projects they share.' } } });
    vi.mocked(chatPackApi.getChatConversation).mockResolvedValue({ id: 'c-refused', title: 'Shop', messages: [{ role: 'user', content: 'hello', at: NOTE_AT }] } as never);
    renderWithProviders(<ChatSurface conversationId="c-refused" hideSidebar />);
    expect(await screen.findByText('Koala could not keep this chat\'s model and agent: Only the owner of this Koala uses it beyond the projects they share.')).toBeInTheDocument();
    expect(chatPackApi.patchChatConversation).toHaveBeenCalledTimes(1);
  });

  it('says of each message whether Koala was asked', async () => {
    channelThread();
    renderWithProviders(<ChatSurface conversationId="channel-p1" channel hideSidebar />);
    await screen.findByText('a note for the team');
    const labels = screen.getAllByTestId('message-address').map((one) => one.textContent);
    expect(labels).toEqual(["posted · Koala wasn't askedAsk Koala", 'asked Koala']);
  });

  it('posts a message without @koala to the channel, naming the button for what it does', async () => {
    channelThread();
    renderWithProviders(<ChatSurface conversationId="channel-p1" channel hideSidebar />);
    await screen.findByText('a note for the team');
    const input = screen.getByPlaceholderText(/post to the channel/i);
    fireEvent.change(input, { target: { value: 'the shop opens at 9' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(channelApi.postChannelMessage).toHaveBeenCalledWith('channel-p1', 'the shop opens at 9', []));
    expect(engineApi.startRun).not.toHaveBeenCalled();
  });

  it('asks Koala about a posted note without posting it again', async () => {
    channelThread();
    renderWithProviders(<ChatSurface conversationId="channel-p1" channel hideSidebar />);
    await screen.findByText('a note for the team');
    fireEvent.click(screen.getByRole('button', { name: 'Ask Koala' }));
    await waitForRunStarted();
    expect(engineApi.startRun).toHaveBeenCalledWith(expect.objectContaining({ message: 'a note for the team', conversationId: 'channel-p1', asks: NOTE_AT }));
    expect(screen.getAllByText('a note for the team')).toHaveLength(1);
  });

  it('sends every message to Koala once Ask Koala is on, and remembers it for the channel', async () => {
    channelThread();
    const { unmount } = renderWithProviders(<ChatSurface conversationId="channel-p1" channel hideSidebar />);
    await screen.findByText('a note for the team');
    const toggle = screen.getByRole('button', { name: /ask koala: off/i });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(toggle);
    expect(screen.getByRole('button', { name: /asking koala/i })).toHaveAttribute('aria-pressed', 'true');
    const input = screen.getByPlaceholderText(/ask koala/i);
    fireEvent.change(input, { target: { value: 'add an e2e test' } });
    expect(screen.getByRole('button', { name: 'Send message' })).toHaveTextContent('Ask Koala');
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitForRunStarted();
    expect(engineApi.startRun).toHaveBeenCalledWith(expect.objectContaining({ message: 'add an e2e test' }));
    expect(vi.mocked(engineApi.startRun).mock.calls[0]![0]).not.toHaveProperty('asks');
    expect(channelApi.postChannelMessage).not.toHaveBeenCalled();
    unmount();
    renderWithProviders(<ChatSurface conversationId="channel-p1" channel hideSidebar />);
    expect(await screen.findByRole('button', { name: /asking koala/i })).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('what was asked of Koala on Home', () => {
  afterEach(() => { useAskedStore.setState({ asked: null }); });

  it('is sent once in the conversation made for it, without the person sending it again', async () => {
    useAskedStore.setState({ asked: { conversationId: 'c1', text: 'Is anything of mine not working?' } });
    renderWithProviders(<ChatSurface conversationId="c1" />);
    await waitForRunStarted();
    expect(engineApi.startRun).toHaveBeenCalledWith(expect.objectContaining({ agent: 'koala', message: 'Is anything of mine not working?', conversationId: 'c1' }));
    expect(useAskedStore.getState().asked).toBeNull();
    expect(await screen.findByText('Is anything of mine not working?')).toBeInTheDocument();
  });

  it('is not sent in another conversation', async () => {
    useAskedStore.setState({ asked: { conversationId: 'c9', text: 'Is anything of mine not working?' } });
    renderWithProviders(<ChatSurface conversationId="c1" />);
    await screen.findByPlaceholderText(/message/i);
    await waitFor(() => expect(chatPackApi.getChatConversation).toHaveBeenCalledWith('c1'));
    expect(engineApi.startRun).not.toHaveBeenCalled();
    expect(useAskedStore.getState().asked).toEqual({ conversationId: 'c9', text: 'Is anything of mine not working?' });
  });
});

describe('ChatSurface — unified persona-pack chat surface', () => {
  it('renders the input and starts an engine run on the koala agent', async () => {
    renderWithProviders(<ChatSurface conversationId="c1" />);

    const input = screen.getByPlaceholderText(/message/i);
    fireEvent.change(input, { target: { value: 'hi' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));

    await waitForRunStarted();
    expect(engineApi.startRun).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: 'koala',
        message: 'hi',
        conversationId: 'c1',
        inputs: { conversationId: 'c1' },
      }),
    );

    emit(
      { type: 'content', delta: 'Hello' },
      { type: 'content', delta: ' world' },
      { type: 'run.finished', outcome: 'ok' },
    );
    await waitFor(() => expect(screen.getByText('Hello world')).toBeInTheDocument());
  });

  it('keeps a file attached in a project\'s chat among that project\'s files, named for it on the message sent, holding the send while the project loads', async () => {
    let projectsRead!: (projects: { id: string; name: string }[]) => void;
    vi.mocked(projectsApi.listProjects).mockReturnValue(new Promise((resolve) => { projectsRead = resolve; }) as never);
    vi.mocked(filesApi.uploadStoredFile).mockResolvedValue({ id: 'f-1' } as never);
    renderWithProviders(<ChatSurface conversationId="c1" binding={{ projectId: 'p1' }} />);
    await waitFor(() => expect(projectsApi.listProjects).toHaveBeenCalled());

    fireEvent.change(screen.getByLabelText('Files to attach'), { target: { files: [new File(['menu'], 'menu.txt', { type: 'text/plain' })] } });
    await waitFor(() => expect(filesApi.uploadStoredFile).toHaveBeenCalled());
    expect(vi.mocked(filesApi.uploadStoredFile).mock.calls[0]!.slice(0, 2)).toEqual([{ kind: 'project', projectId: 'p1' }, 'chats/c1/menu.txt']);
    fireEvent.change(screen.getByPlaceholderText(/message/i), { target: { value: 'here is the menu' } });
    expect(await screen.findByText('Loading the project these files are kept in')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /send/i })).toBeDisabled();

    await act(async () => { projectsRead([{ id: 'p1', name: 'Shop' }]); });
    await waitFor(() => expect(screen.getByRole('button', { name: /send/i })).toBeEnabled());
    expect(screen.queryByText('Loading the project these files are kept in')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /send/i }));

    await waitForRunStarted();
    expect(within(await screen.findByTestId('message-attachments')).getByRole('link', { name: /menu\.txt/ })).toHaveAttribute('title', 'chats/c1/menu.txt in Shop\'s files');
  });

  it('posts one of the person\'s own gifs again: picked from the message box, kept with the chat, and on the message sent', async () => {
    vi.mocked(projectsApi.listProjects).mockResolvedValue([{ id: 'p1', name: 'Shop' }] as never);
    vi.mocked(filesApi.listOwnGifs).mockResolvedValue([{ id: 'g1', name: 'party.gif', size: 2048, addedAt: '2026-12-29T10:00:00Z' }]);
    vi.mocked(filesApi.postOwnGif).mockResolvedValue({ id: 'f-2', path: 'chats/c1/party.gif', size: 2048, type: 'image/gif' });
    renderWithProviders(<ChatSurface conversationId="c1" binding={{ projectId: 'p1' }} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add a gif' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Post party.gif' }));
    await waitFor(() => expect(filesApi.postOwnGif).toHaveBeenCalledWith({ kind: 'project', projectId: 'p1' }, 'chats/c1/party.gif', 'g1'));
    await waitFor(() => expect(screen.getByRole('button', { name: /send/i })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /send/i }));
    await waitForRunStarted();
    expect(within(await screen.findByTestId('message-attachments')).getByRole('img', { name: 'party.gif' })).toBeInTheDocument();
  });

  it('says why a file attached in a project\'s chat cannot be sent when the project cannot be read', async () => {
    vi.mocked(projectsApi.listProjects).mockRejectedValue(Object.assign(new Error('500'), { response: { data: { error: 'Mongo is down.' } } }));
    vi.mocked(filesApi.uploadStoredFile).mockResolvedValue({ id: 'f-1' } as never);
    renderWithProviders(<ChatSurface conversationId="c1" binding={{ projectId: 'p1' }} />);
    await waitFor(() => expect(projectsApi.listProjects).toHaveBeenCalled());

    fireEvent.change(screen.getByLabelText('Files to attach'), { target: { files: [new File(['menu'], 'menu.txt', { type: 'text/plain' })] } });
    await waitFor(() => expect(filesApi.uploadStoredFile).toHaveBeenCalled());
    fireEvent.change(screen.getByPlaceholderText(/message/i), { target: { value: 'here is the menu' } });

    expect(await screen.findByText('The project these files are kept in could not be read: Mongo is down.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /send/i })).toBeDisabled();
    expect(engineApi.startRun).not.toHaveBeenCalled();
  });

  it('keeps a streaming run alive across an unmount and remount (navigating away and back)', async () => {
    const first = renderWithProviders(<ChatSurface conversationId="c1" />);
    fireEvent.change(screen.getByPlaceholderText(/message/i), { target: { value: 'hi' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));

    await waitForRunStarted();
    emit({ type: 'content', delta: 'Hello' });
    await waitFor(() => expect(screen.getByText('Hello')).toBeInTheDocument());

    first.unmount();
    emit({ type: 'content', delta: ' world' });

    renderWithProviders(<ChatSurface conversationId="c1" />);
    await waitFor(() => expect(screen.getByText('Hello world')).toBeInTheDocument());

    emit({ type: 'run.finished', outcome: 'ok' });
  });

  it('does not lose or duplicate a turn when the sidebar switches conversations while it is still streaming', async () => {
    const { rerender } = renderWithProviders(<ChatSurface conversationId="c1" />);
    fireEvent.change(screen.getByPlaceholderText(/message/i), { target: { value: 'hi' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));

    rerender(<QueryClientProvider client={queryClient}><ChatSurface conversationId="c2" /></QueryClientProvider>);
    rerender(<QueryClientProvider client={queryClient}><ChatSurface conversationId="c1" /></QueryClientProvider>);

    await waitForRunStarted();
    emit({ type: 'content', delta: 'Hello' }, { type: 'run.finished', outcome: 'ok' });

    await waitFor(() => expect(screen.getByText('Hello')).toBeInTheDocument());
    expect(screen.getAllByText('hi')).toHaveLength(1);
    expect(screen.getAllByText('Hello')).toHaveLength(1);
  });

  it('keeps the partial reply, thinking, and tool call visible after Stop is clicked mid-stream', async () => {
    renderWithProviders(<ChatSurface conversationId="c1" />);
    fireEvent.change(screen.getByPlaceholderText(/message/i), { target: { value: 'hi' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));

    await waitForRunStarted();
    emit(
      { type: 'thinking', delta: 'pondering' },
      { type: 'content', delta: 'Partial answer' },
      { type: 'tool.called', nodeId: 'c.cwd.run_command', callId: 'tc1', name: 'run_command', args: '{"command":"ls"}' },
    );
    await waitFor(() => expect(screen.getByText('Partial answer')).toBeInTheDocument());

    fireEvent.click(screen.getByTitle(/stop gen/i));

    expect(engineApi.cancelRun).toHaveBeenCalledWith(RUN_ID);
    expect(screen.getByText('run_command')).toBeInTheDocument();
    expect(screen.getByText(/interrupted/i)).toBeInTheDocument();
    expect(screen.getByText('Stopped')).toBeInTheDocument();

    emit({ type: 'run.finished', outcome: 'interrupted' });
    await waitFor(() => expect(screen.getAllByText('Partial answer')).toHaveLength(1));
  });

  it('keeps the partial reply when the run ends failed', async () => {
    renderWithProviders(<ChatSurface conversationId="c1" />);
    fireEvent.change(screen.getByPlaceholderText(/message/i), { target: { value: 'hi' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));

    await waitForRunStarted();
    emit({ type: 'content', delta: 'Partial before drop' });
    await waitFor(() => expect(screen.getByText('Partial before drop')).toBeInTheDocument());

    emit({ type: 'run.finished', outcome: 'failed', reason: 'network reset' });

    await screen.findByText(/Turn stopped: network reset/);
    expect(screen.getByText(/Stopped early: network reset/)).toBeInTheDocument();
  });

  it('renders a thinking pane when thinking events arrive', async () => {
    renderWithProviders(<ChatSurface conversationId="c1" />);
    const inp = screen.getByPlaceholderText(/message/i);
    fireEvent.change(inp, { target: { value: 'hi' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));

    await waitForRunStarted();
    emit(
      { type: 'thinking', delta: 'let me think' },
      { type: 'content', delta: 'Answer' },
      { type: 'run.finished', outcome: 'ok' },
    );

    await waitFor(() => expect(screen.getByText('let me think')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText('Answer')).toBeInTheDocument());
  });

  it('shows a tool pill that flips to done when tool.result arrives', async () => {
    renderWithProviders(<ChatSurface conversationId="c1" />);
    const inp = screen.getByPlaceholderText(/message/i);
    fireEvent.change(inp, { target: { value: 'logs' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));

    await waitForRunStarted();
    emit(
      { type: 'tool.called', callId: 'tc1', name: 'get_logs', args: '{"pod":"p"}' },
      { type: 'tool.result', callId: 'tc1', ok: true, digest: 'log lines...' },
      { type: 'content', delta: 'Done' },
      { type: 'run.finished', outcome: 'ok' },
    );

    await waitFor(() => expect(within(screen.getByLabelText('Tools used')).getByText('get_logs')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /get_logs/ }));
    fireEvent.click(within(screen.getByLabelText('Every get_logs call')).getByText('get_logs'));
    await waitFor(() => expect(screen.getByText('log lines...')).toBeInTheDocument());
  });

  it('renders initial messages and handles markdown formatting', () => {
    renderWithProviders(
      <ChatSurface
        initialMessages={[
          { role: 'user', content: 'hello from user' },
          { role: 'assistant', content: '**Bold reply** and `code`' },
        ]}
      />
    );

    expect(screen.getByText('hello from user')).toBeInTheDocument();
    expect(screen.getByText('Bold reply')).toBeInTheDocument();
    expect(screen.getByText('code')).toBeInTheDocument();
  });

  it('shows what Koala sees about what the conversation is bound to, above its messages and while it is empty', async () => {
    vi.mocked(chatPackApi.getConversationContext).mockResolvedValue({ given: { treeId: 't1', tree: 'Tree "Shop" (t1).' }, text: 'treeId: t1\n\ntree: Tree "Shop" (t1).' });
    vi.mocked(chatPackApi.getChatConversation).mockResolvedValue({ id: 'c1', title: 'T', messages: [{ role: 'user', content: 'hello from user' }] } as never);
    const { unmount } = renderWithProviders(<ChatSurface conversationId="c1" />);
    await screen.findByText('hello from user');
    const context = await screen.findByTestId('conversation-context');
    expect(context).toHaveTextContent('What Koala sees about this tree');
    expect(context.compareDocumentPosition(screen.getByText('hello from user')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(chatPackApi.getConversationContext).toHaveBeenCalledWith('c1');
    unmount();
    vi.mocked(chatPackApi.getChatConversation).mockResolvedValue({ id: 'c2', title: 'T', messages: [] } as never);
    renderWithProviders(<ChatSurface conversationId="c2" pinned intro={<p>Ask Koala</p>} />);
    expect(await screen.findByTestId('chat-intro')).toHaveTextContent('Ask Koala');
    expect(await screen.findByTestId('conversation-context')).toBeInTheDocument();
  });

  it('says it could not read the conversation rather than showing it empty, and shows its messages once Koala answers', async () => {
    vi.mocked(chatPackApi.getChatConversation).mockRejectedValueOnce(new Error('Request failed with status code 502')).mockResolvedValue({ id: 'c1', title: 'T', messages: [{ role: 'user', content: 'hello from user' }] } as never);
    renderWithProviders(<ChatSurface conversationId="c1" />);
    await saysItCouldNotRead('conversation', 'Request failed with status code 502', () => screen.findByText('hello from user'));
  });

  it('shows the chat\'s files beside it once it exists, in a channel too', async () => {
    vi.mocked(chatPackApi.getChatConversation).mockResolvedValue({ id: 'c1', title: 'T', messages: [{ role: 'user', content: 'hello from user' }] } as never);
    renderWithProviders(<ChatSurface conversationId="c1" />);
    await screen.findByText('hello from user');
    expect(screen.queryByRole('complementary', { name: 'Files in this chat' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Files' }));
    const panel = await screen.findByRole('complementary', { name: 'Files in this chat' });
    expect(await within(panel).findByText('notes.txt')).toBeInTheDocument();
    expect(filesApi.listStoredFiles).toHaveBeenCalledWith({ kind: 'conversation', conversationId: 'c1' }, '');
    fireEvent.click(screen.getByRole('button', { name: 'Files' }));
    expect(screen.queryByRole('complementary', { name: 'Files in this chat' })).not.toBeInTheDocument();
  });

  it('offers no files before the chat exists', () => {
    renderWithProviders(<ChatSurface />);
    expect(screen.queryByRole('button', { name: 'Files' })).not.toBeInTheDocument();
  });

  it('shows a channel\'s files under the channel', async () => {
    vi.mocked(chatPackApi.getChatConversation).mockResolvedValue({ id: 'channel-p1', title: 'Shop', messages: [{ role: 'user', content: 'a note' }] } as never);
    renderWithProviders(<ChatSurface conversationId="channel-p1" channel hideSidebar />);
    await screen.findByText('a note');
    fireEvent.click(screen.getByRole('button', { name: 'Files' }));
    await waitFor(() => expect(filesApi.listStoredFiles).toHaveBeenCalledWith({ kind: 'conversation', conversationId: 'channel-p1' }, ''));
  });

  it('shows nothing of the sort for a conversation bound to nothing', async () => {
    vi.mocked(chatPackApi.getChatConversation).mockResolvedValue({ id: 'c1', title: 'T', messages: [{ role: 'user', content: 'hello from user' }] } as never);
    renderWithProviders(<ChatSurface conversationId="c1" />);
    await screen.findByText('hello from user');
    await waitFor(() => expect(chatPackApi.getConversationContext).toHaveBeenCalled());
    expect(screen.queryByTestId('conversation-context')).not.toBeInTheDocument();
  });

  it('shows the koala while a conversation is being fetched, not an empty thread', () => {
    renderWithProviders(<ChatSurface conversationId="c1" />);
    expect(screen.getByRole('status')).toHaveTextContent(/Fetching this conversation/i);
  });

  it('keeps the composer usable while the conversation loads', () => {
    renderWithProviders(<ChatSurface conversationId="c1" />);
    expect(screen.getByPlaceholderText(/message/i)).toBeInTheDocument();
  });

  it('renders starter prompt chips in empty state and sends when clicked', async () => {
    renderWithProviders(<ChatSurface conversationId="c1" />);

    expect(await screen.findByText('Put an app on my machine')).toBeInTheDocument();
    expect(screen.getByText('Build something')).toBeInTheDocument();
    expect(screen.getByText('What is wrong?')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Put an app on my machine'));

    await waitForRunStarted();
    const started = vi.mocked(engineApi.startRun).mock.calls.at(-1)?.[0];
    expect(started).toMatchObject({ agent: 'koala', conversationId: 'c1' });
    expect(started?.message).toBe('Set up a photo library for the family.');
    expect(started?.inputs).toEqual({ conversationId: 'c1' });

    emit({ type: 'run.finished', outcome: 'ok' });
    await waitFor(() =>
      expect(useLiveTurnsStore.getState().turns[conversationTurnKey('c1')]?.status).toBe('done'),
    );
  });

  it('is headed as a page when it is the Chat page: its name, History and New chat in the header, and who answers on which model with the way to change it', async () => {
    renderWithProviders(<ChatSurface conversationId="c1" page={{ title: 'Chat', about: 'You and Koala, for what is not about one project.' }} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Chat' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New chat' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'History' }));
    expect(await screen.findByRole('button', { name: 'Change the model that answers' })).toBeInTheDocument();
    expect(screen.getByText(/^Answering:/)).toBeInTheDocument();
    expect(screen.queryByTitle('Which model answers in this conversation')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Change the model that answers' }));
    expect(await screen.findByRole('button', { name: 'Close model picker' })).toBeInTheDocument();
  });

  it('keeps its bar and its model chip where it is not a page', async () => {
    renderWithProviders(<ChatSurface conversationId="c1" />);
    expect(await screen.findByTitle('Which model answers in this conversation')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    expect(screen.queryByText(/^Answering:/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Toggle history' })).toBeInTheDocument();
  });

  it('renders avatars for user and assistant messages in conversation stream', async () => {
    renderWithProviders(
      <ChatSurface
        initialMessages={[
          { role: 'user', content: 'What is the cluster status?' },
          { role: 'assistant', content: 'All 3 nodes are ready.' },
        ]}
      />
    );

    expect(screen.getByText('You')).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByText('KOALA').length).toBeGreaterThanOrEqual(1));
    expect(screen.getByText('What is the cluster status?')).toBeInTheDocument();
    expect(screen.getByText('All 3 nodes are ready.')).toBeInTheDocument();
  });

  it('shows an approval card when the run asks about a tool call, and settles it on decision', async () => {
    renderWithProviders(<ChatSurface conversationId="c1" />);
    const input = screen.getByPlaceholderText(/message/i);
    fireEvent.change(input, { target: { value: 'run it' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));

    await waitForRunStarted();
    emit(
      { type: 'tool.called', callId: 'tc1', name: 'run_command', args: '{"command":"docker compose up"}' },
      { type: 'notice', level: 'warn', nodeId: 'turn.run_command', callId: 'tc1', tool: 'run_command', message: 'Koala wants to run run_command on this run: {"command":"docker compose up"}' },
    );

    const allowText = 'Koala wants to run run_command on this run: {"command":"docker compose up"}';
    const marker = await screen.findByTestId('chat-card-marker');
    expect(marker).toHaveTextContent('Tool call: Run run_command · waits for you');
    expect(screen.getByRole('tab', { name: /Cards/ })).toHaveTextContent('1');
    fireEvent.click(marker);
    expect(screen.getByRole('tab', { name: /Cards/ })).toHaveAttribute('aria-selected', 'true');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Allow run_command in this chat' })).toBeInTheDocument());
    expect(screen.getByText(allowText)).toBeInTheDocument();
    expect(screen.getByText('run_command {"command":"docker compose up"}')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Allow run_command in this chat' }));
    await waitFor(() =>
      expect(engineApi.approveRunCall).toHaveBeenCalledWith(RUN_ID, { callId: 'tc1', allowed: true, conversationId: 'c1', tool: 'run_command' }),
    );
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Allow run_command in this chat' })).not.toBeInTheDocument());
    expect(screen.queryByRole('tab', { name: /Cards/ })).not.toBeInTheDocument();

    emit(
      { type: 'tool.result', callId: 'tc1', ok: true, digest: 'compose up done' },
      { type: 'content', delta: 'All up' },
      { type: 'run.finished', outcome: 'ok' },
    );
    await waitFor(() => expect(screen.getByText('All up')).toBeInTheDocument());
  });

  it('answers the call an agent on a machine asks about, and auto mode for the chat lets it through', async () => {
    renderWithProviders(<ChatSurface conversationId="c1" />);
    fireEvent.change(screen.getByPlaceholderText(/message/i), { target: { value: 'research it' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));

    await waitForRunStarted();
    emit(
      { type: 'tool.called', callId: 'tc9', name: 'research', args: '{"question":"port"}' },
      { type: 'notice', level: 'warn', nodeId: 'work', callId: 'ext-abc', tool: 'antigravity: Write tabby-port.md', message: 'research wants to run antigravity: Write tabby-port.md on OZ-001TallGeese: Write tabby-port.md' },
    );

    fireEvent.click(await screen.findByTestId('chat-card-marker'));
    fireEvent.click(await screen.findByRole('button', { name: 'Auto mode for this chat' }));
    await waitFor(() => expect(autoModeApi.setConversationAutoMode).toHaveBeenCalledWith('c1', true));
    await waitFor(() => expect(engineApi.approveRunCall).toHaveBeenCalledWith(RUN_ID, { callId: 'ext-abc', allowed: true }));
    expect(await screen.findByRole('button', { name: /Auto mode: on/ })).toHaveAttribute('aria-pressed', 'true');
  });

  it('shows each call asking at once as its own card, answers each by its own call, and lets every one through when auto mode is switched on', async () => {
    renderWithProviders(<ChatSurface conversationId="c1" />);
    fireEvent.change(screen.getByPlaceholderText(/message/i), { target: { value: 'research it' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));

    await waitForRunStarted();
    emit(
      { type: 'notice', level: 'warn', nodeId: 'work', callId: 'ext-a', tool: 'antigravity.execute', message: 'research wants to run antigravity.execute on Desk: ls' },
      { type: 'notice', level: 'warn', nodeId: 'work', callId: 'ext-b', tool: 'antigravity.edit', message: 'research wants to run antigravity.edit on Desk: write notes.md' },
      { type: 'notice', level: 'warn', nodeId: 'work', callId: 'ext-c', tool: 'antigravity.fetch', message: 'research wants to run antigravity.fetch on Desk: fetch' },
    );

    expect(await screen.findByRole('tab', { name: /Cards/ })).toHaveTextContent('3');
    fireEvent.click(screen.getByRole('tab', { name: /Cards/ }));
    expect(await screen.findByText('research wants to run antigravity.execute on Desk: ls')).toBeInTheDocument();
    expect(screen.getByText('research wants to run antigravity.edit on Desk: write notes.md')).toBeInTheDocument();

    const denies = screen.getAllByRole('button', { name: 'Refuse' });
    expect(denies).toHaveLength(3);
    fireEvent.click(denies[1]!);
    await waitFor(() => expect(engineApi.approveRunCall).toHaveBeenCalledWith(RUN_ID, { callId: 'ext-b', allowed: false }));
    await waitFor(() => expect(screen.queryByText('research wants to run antigravity.edit on Desk: write notes.md')).not.toBeInTheDocument());

    emit({ type: 'tool.result', callId: 'ext-c', ok: true, digest: 'answered elsewhere' });
    await waitFor(() => expect(screen.queryByText('research wants to run antigravity.fetch on Desk: fetch')).not.toBeInTheDocument());
    emit({ type: 'notice', level: 'warn', nodeId: 'work', callId: 'ext-d', tool: 'antigravity.execute', message: 'research wants to run antigravity.execute on Desk: pwd' });

    fireEvent.click(await screen.findByRole('button', { name: /Auto mode: off/ }));
    await waitFor(() => expect(engineApi.approveRunCall).toHaveBeenCalledWith(RUN_ID, { callId: 'ext-a', allowed: true }));
    await waitFor(() => expect(engineApi.approveRunCall).toHaveBeenCalledWith(RUN_ID, { callId: 'ext-d', allowed: true }));
    expect(engineApi.approveRunCall).toHaveBeenCalledTimes(3);
  });

  it('switches the chat\u2019s auto mode on and back off beside the model', async () => {
    renderWithProviders(<ChatSurface conversationId="c1" />);
    fireEvent.click(await screen.findByRole('button', { name: /Auto mode: off/ }));
    await waitFor(() => expect(autoModeApi.setConversationAutoMode).toHaveBeenLastCalledWith('c1', true));
    fireEvent.click(await screen.findByRole('button', { name: /Auto mode: on/ }));
    await waitFor(() => expect(autoModeApi.setConversationAutoMode).toHaveBeenLastCalledWith('c1', false));
    expect(await screen.findByRole('button', { name: /Auto mode: off/ })).toHaveAttribute('aria-pressed', 'false');
    expect(engineApi.approveRunCall).not.toHaveBeenCalled();
  });

  it('runs the turn on the conversation\u2019s own agent, with its pinned model', async () => {
    vi.mocked(chatPackApi.getChatConversation).mockImplementation(async (id: string) => ({
      id,
      title: 'Test Conversation',
      messages: [],
      modelId: 'm1',
      agentSlug: 'heron',
    }) as never);

    renderWithProviders(<ChatSurface conversationId="c1" />);
    await screen.findByRole('button', { name: /m1-model/ });
    fireEvent.change(screen.getByPlaceholderText(/message/i), { target: { value: 'hello' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));

    await waitForRunStarted();
    expect(engineApi.startRun).toHaveBeenCalledWith(expect.objectContaining({
      agent: 'heron',
      message: 'hello',
      conversationId: 'c1',
      modelId: 'm1',
    }));
    expect(chatPackApi.patchChatConversation).not.toHaveBeenCalled();
  });

  it('patches the conversation when a different model is picked in the drawer', async () => {
    vi.mocked(chatPackApi.getChatConversation).mockImplementation(async (id: string) => ({
      id,
      title: 'Test Conversation',
      messages: [],
      modelId: 'm1',
    }) as never);

    renderWithProviders(<ChatSurface conversationId="c1" />);
    fireEvent.change(screen.getByPlaceholderText(/message/i), { target: { value: 'hello' } });

    const modelButton = await screen.findByRole('button', { name: /m1-model/ });
    fireEvent.click(modelButton);
    fireEvent.change(screen.getByRole('textbox', { name: /filter models/i }), { target: { value: 'm2' } });
    fireEvent.click(await screen.findByRole('button', { name: /m2-model/ }));

    await waitFor(() =>
      expect(chatPackApi.patchChatConversation)
        .toHaveBeenCalledWith('c1', { modelId: 'm2', agentSlug: 'koala', modelReach: 'handoffs' }),
    );
  });

  it('saves a new conversation\'s default picks once, not on every render while a reply streams', async () => {
    queryClient.clear();
    renderWithProviders(<ChatSurface conversationId="c-fresh" />);
    await waitFor(() => expect(chatPackApi.patchChatConversation).toHaveBeenCalledWith('c-fresh', expect.objectContaining({ agentSlug: 'koala' })));

    fireEvent.change(screen.getByPlaceholderText(/message/i), { target: { value: 'hello' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));
    await waitForRunStarted();
    emit({ type: 'content', delta: 'Hi' });
    emit({ type: 'content', delta: ' there' });
    await screen.findByText(/Hi there/);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(chatPackApi.patchChatConversation).toHaveBeenCalledTimes(1);
  });

  it('persists the pick to the conversation when an agent is chosen in the drawer', async () => {
    const { within } = await import('@testing-library/react');
    const chipTitle = 'Pick who answers in this conversation, and see its directives and tools';

    renderWithProviders(<ChatSurface conversationId="c1" />);
    await waitFor(() => expect(screen.getByTitle(chipTitle)).toHaveTextContent('Koala'));
    fireEvent.click(screen.getByTitle(chipTitle));

    const drawer = screen.getByText('Agent & Capabilities').closest('.fixed') as HTMLElement;
    fireEvent.click(within(drawer).getByRole('button', { name: /Heron/ }));
    expect(within(drawer).getByText('read')).toBeInTheDocument();
    fireEvent.click(await within(drawer).findByRole('button', { name: /use this agent/i }));

    await waitFor(() =>
      expect(chatPackApi.patchChatConversation)
        .toHaveBeenCalledWith('c1', expect.objectContaining({ agentSlug: 'heron' })),
    );
    await waitFor(() => expect(screen.getByTitle(chipTitle)).toHaveTextContent('Heron'));
  });

});
describe('a turn drawn from its log', () => {
  it('draws a turn already under way when the conversation loads, from the start of its log, then follows it', async () => {
    deliver('run-earlier', { runId: 'run-earlier', at: AT, type: 'content', nodeId: 'turn', delta: 'Halfway through ' } as EngineEvent, false);
    deliver('run-earlier', { runId: 'run-earlier', at: AT, type: 'tool.called', nodeId: 'tools', callId: 'c1', name: 'get_logs', args: '{}' } as EngineEvent, false);
    vi.mocked(chatPackApi.getChatConversation).mockImplementation(async (id: string) => ({
      id, title: 'Mid-turn', liveTurn: { runId: 'run-earlier', startedAt: AT },
      messages: [{ role: 'user', content: 'what is wrong?', at: AT }],
    }) as never);

    renderWithProviders(<ChatSurface conversationId="c1" />);

    await waitFor(() => expect(screen.getByText(/Halfway through/)).toBeInTheDocument());
    expect(within(screen.getByLabelText('Tools used')).getByText('get_logs')).toBeInTheDocument();
    expect(screen.getAllByText('get_logs')).toHaveLength(2);
    expect(engineApi.startRun).not.toHaveBeenCalled();

    deliver('run-earlier', { runId: 'run-earlier', at: AT, type: 'content', nodeId: 'turn', delta: 'and done.' } as EngineEvent);
    await waitFor(() => expect(screen.getByText(/Halfway through and done\./)).toBeInTheDocument());
  });

  it('stops drawing a turn that turns out to be about builds the reader may not see, takes back what it drew, and says Koala is answering about them', async () => {
    const midTurn = (hidden: boolean) => ({
      id: 'channel-p1', title: 'Shop', kind: 'channel', projectId: 'p1', liveTurn: { runId: 'run-builds', startedAt: AT, ...(hidden ? { hidden: 'builds' } : {}) },
      messages: [{ id: 'q', role: 'user', content: 'did the build pass?', at: AT, authorName: 'ann@example.com', runId: 'run-builds' }],
    });
    deliver('run-builds', { runId: 'run-builds', at: AT, type: 'content', nodeId: 'turn', delta: 'Let me look ' } as EngineEvent, false);
    vi.mocked(chatPackApi.getChatConversation).mockResolvedValue(midTurn(false) as never);
    renderWithProviders(<ChatSurface conversationId="channel-p1" channel hideSidebar />);
    await waitFor(() => expect(screen.getByText(/Let me look/)).toBeInTheDocument());
    expect(screen.queryByTestId('answering-hidden')).toBeNull();

    vi.mocked(chatPackApi.getChatConversation).mockResolvedValue(midTurn(true) as never);
    act(() => socketHandlers.get('conversation-message')?.({ conversationId: 'channel-p1' }));
    expect(await screen.findByTestId('answering-hidden')).toHaveTextContent('Koala is answering about the project\'s builds, which your role does not show.');
    expect(screen.queryByText(/Let me look/)).toBeNull();
    expect(screen.getByText('did the build pass?')).toBeInTheDocument();

    vi.mocked(chatPackApi.getChatConversation).mockResolvedValue({ ...midTurn(true), liveTurn: undefined, messages: [...midTurn(true).messages, { id: 'a', role: 'assistant', content: '', hidden: 'builds', at: AT, runId: 'run-builds' }] } as never);
    act(() => socketHandlers.get('conversation-message')?.({ conversationId: 'channel-p1' }));
    expect(await screen.findByText('Koala answered about the project\'s builds, which your role does not show.')).toBeInTheDocument();
    expect(screen.queryByTestId('answering-hidden')).toBeNull();
  });

  it('never follows a turn that is about such builds from the start', async () => {
    const { readTurn } = await import('../api/turns');
    vi.mocked(chatPackApi.getChatConversation).mockResolvedValue({ id: 'c-hidden', title: 'Shop', messages: [{ role: 'user', content: 'and now?', at: AT }], liveTurn: { runId: 'run-hidden', startedAt: AT, hidden: 'builds' } } as never);
    renderWithProviders(<ChatSurface conversationId="c-hidden" hideSidebar />);
    expect(await screen.findByTestId('answering-hidden')).toBeInTheDocument();
    expect(readTurn).not.toHaveBeenCalledWith('run-hidden', expect.anything());
  });

  it('fills in what the push missed from the log, so nothing written is lost', async () => {
    renderWithProviders(<ChatSurface conversationId="c1" />);
    fireEvent.change(screen.getByPlaceholderText(/message/i), { target: { value: 'hi' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));
    await waitForRunStarted();

    emit({ type: 'content', delta: 'one ' });
    deliver(RUN_ID, { runId: RUN_ID, at: AT, type: 'content', nodeId: 'turn', delta: 'two ' } as EngineEvent, false);
    emit({ type: 'content', delta: 'three' });

    await waitFor(() => expect(screen.getByText('one two three')).toBeInTheDocument());
    emit({ type: 'run.finished', outcome: 'ok' });
  });
});

describe('a hand-off\'s run in the chat', () => {
  it('draws the child run under its call while it works, keeps the turn going when it ends, and refreshes plans as soon as one is proposed', async () => {
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    renderWithProviders(<ChatSurface conversationId="c1" />);
    fireEvent.change(screen.getByPlaceholderText(/message/i), { target: { value: 'plan it' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));
    await waitForRunStarted();

    const child = (seed: EventSeed) => deliver(RUN_ID, { runId: `${RUN_ID}-planner-1`, at: AT, ...(seed as object) } as EngineEvent);
    emit({ type: 'tool.called', nodeId: 'tools', callId: 'c1', name: 'planner', args: '{}' });
    child({ type: 'run.started', agentId: 'planner', loopId: 'planning', parentRunId: RUN_ID, parentCallId: 'c1' });
    child({ type: 'tool.called', nodeId: 'tools', callId: 'p1', name: 'propose_plan', args: '{}' });

    await waitFor(() => expect(screen.getAllByText('propose_plan')).toHaveLength(2));
    expect(screen.getByText('working — 1 step so far')).toBeInTheDocument();

    invalidate.mockClear();
    child({ type: 'tool.result', nodeId: 'tools', callId: 'p1', ok: true, digest: 'proposed plan p-9' });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: planKeys.all });

    child({ type: 'run.finished', outcome: 'ok' });
    await waitFor(() => expect(screen.getByText('finished — 1 step')).toBeInTheDocument());
    expect(engineApi.cancelRun).not.toHaveBeenCalled();
    expect(useLiveTurnsStore.getState().turns[conversationTurnKey('c1')]?.status).toBe('streaming');

    child({ type: 'content', nodeId: 'turn', delta: 'a stray event after it ended' });
    emit({ type: 'run.finished', outcome: 'ok' });
  });

  it('ignores runs that belong to nobody in this turn', async () => {
    renderWithProviders(<ChatSurface conversationId="c1" />);
    fireEvent.change(screen.getByPlaceholderText(/message/i), { target: { value: 'hi' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));
    await waitForRunStarted();

    deliver('other-turn', { runId: 'someone-else', at: AT, type: 'run.started', agentId: 'research', loopId: 'research', parentRunId: 'other-run', parentCallId: 'c1' } as EngineEvent);
    deliver('other-turn', { runId: 'someone-else', at: AT, type: 'tool.called', nodeId: 'tools', callId: 'z', name: 'search_web', args: '{}' } as EngineEvent);

    expect(screen.queryByText('search_web')).not.toBeInTheDocument();
    emit({ type: 'run.finished', outcome: 'ok' });
  });
});

describe('ChatSurface cards', () => {
  const plan = (id: string, status: 'proposed' | 'adopted', createdAt: string, name: string) => ({
    id, ownerId: 'u1', conversationId: 'c1', status, createdAt, updatedAt: createdAt,
    plan: { tree: { type: 'odoo-addons', name }, branches: [] },
  });

  beforeEach(() => {
    vi.mocked(chatPackApi.getChatConversation).mockResolvedValue({
      id: 'c1',
      title: 'T',
      messages: [
        { role: 'user', content: 'make a label', at: '2026-10-14T10:00:00.000Z' },
        { role: 'assistant', content: 'Here is a plan.', at: '2026-10-14T10:00:05.000Z' },
        { role: 'user', content: 'and the dates', at: '2026-10-14T10:05:00.000Z' },
        { role: 'assistant', content: 'Here is another.', at: '2026-10-14T10:05:05.000Z' },
      ],
    } as never);
    vi.mocked(plansApi.listPlans).mockResolvedValue([
      plan('p1', 'adopted', '2026-10-14T10:00:04.000Z', 'Labels'),
      plan('p2', 'proposed', '2026-10-14T10:05:04.000Z', 'Dates'),
    ] as never);
  });

  it('puts the cards in a column beside a wide chat, waiting ones first, with a marker where each was raised', async () => {
    const wide = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 1400 } as DOMRect);
    try {
      renderWithProviders(<ChatSurface conversationId="c1" />);
      const column = await screen.findByRole('complementary', { name: 'Cards' });
      await waitFor(() => expect(column.querySelectorAll('[data-testid="chat-card"]')).toHaveLength(2));
      expect(column).toHaveTextContent('1 waiting for you');
      expect(Array.from(column.querySelectorAll('[data-testid="plan-proposal"]')).map((card) => card.textContent)).toEqual([
        expect.stringContaining('“Dates”'),
        expect.stringContaining('“Labels”'),
      ]);
      expect(screen.queryByRole('tab', { name: /Cards/ })).not.toBeInTheDocument();

      const markers = screen.getAllByTestId('chat-card-marker');
      expect(markers.map((marker) => marker.textContent)).toEqual([
        'Plan: New odoo-addons tree “Labels” · approved',
        'Plan: New odoo-addons tree “Dates” · waits for you',
      ]);
      expect(screen.getByText('make a label').compareDocumentPosition(markers[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(markers[0]!.compareDocumentPosition(screen.getByText('Here is a plan.')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

      fireEvent.click(markers[0]!);
      expect(column.querySelector('[data-focused="true"]')).toHaveTextContent('“Labels”');
    } finally {
      wide.mockRestore();
    }
  });

  it('keeps them on a Cards tab in a narrow chat, counting the ones that wait for you', async () => {
    renderWithProviders(<ChatSurface conversationId="c1" />);
    const tab = await screen.findByRole('tab', { name: /Cards/ });
    expect(tab).toHaveTextContent('1');
    expect(screen.queryByRole('complementary', { name: 'Cards' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('chat-cards')).not.toBeInTheDocument();

    fireEvent.click(tab);
    await waitFor(() => expect(screen.getAllByTestId('chat-card')).toHaveLength(2));
    fireEvent.click(screen.getByRole('tab', { name: 'Chat' }));
    expect(screen.queryByTestId('chat-cards')).not.toBeInTheDocument();
  });
});

describe('ChatSurface when the Koala cannot read what the chat shows', () => {
  const reads: [string, () => { mockRejectedValueOnce: (error: Error) => unknown }][] = [
    ['plans', () => vi.mocked(plansApi.listPlans)],
    ['proposed changes', () => vi.mocked(actionsApi.listConversationActions)],
    ['secret requests', () => vi.mocked(secretRequestsApi.listConversationSecretRequests)],
    ['MCP server requests', () => vi.mocked(mcpApi.listMcpRequests)],
    ['access requests', () => vi.mocked(accessApi.listAccessRequests)],
    ['internet access requests', () => vi.mocked(egressApi.listEgressRequests)],
    ['conversations', () => vi.mocked(chatPackApi.listChatConversations)],
    ['agents', () => vi.mocked(agentsApi.listAgents)],
    ['models', () => vi.mocked(modelsApi.listModels)],
    ['chat model', () => vi.mocked(engineApi.chatModelOf)],
  ];

  it('says it could not read the default model rather than going on as if none were set', async () => {
    const refetch = vi.fn(async () => undefined);
    vi.mocked(modelsApi.useDefaultModel).mockReturnValue({ data: undefined, isError: true, error: new Error('Request failed with status code 500'), refetch } as never);
    renderWithProviders(<ChatSurface conversationId="c1" />);
    const failure = await screen.findByRole('alert');
    expect(failure).toHaveTextContent('Koala could not read its default model: Request failed with status code 500');
    fireEvent.click(within(failure).getByRole('button', { name: 'Try again' }));
    expect(refetch).toHaveBeenCalled();
  });

  it.each(reads)('says it could not read its %s rather than showing none, and stops once it answers again', async (what, read) => {
    read().mockRejectedValueOnce(new Error('Request failed with status code 500'));
    renderWithProviders(<ChatSurface conversationId="c1" />);
    const failure = await screen.findByRole('alert');
    expect(failure).toHaveTextContent(`Koala could not read its ${what}: Request failed with status code 500`);
    fireEvent.click(within(failure).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });

  it('says it could not read the MCP servers where the chat would offer them, rather than offering none', async () => {
    vi.mocked(mcpApi.listMcpServers).mockRejectedValueOnce(new Error('Request failed with status code 503'));
    renderWithProviders(<ChatSurface conversationId="c1" />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Koala could not read its MCP servers: Request failed with status code 503');
  });
});

describe('ChatSurface naming the model a chat runs on', () => {
  it('names the agent on the person\'s machine the chat runs on when nothing is picked for it', async () => {
    machineDevices.push({ id: 'd1', name: 'studio', online: true, agents: [{ id: 'agy', title: 'Antigravity', state: 'ready', models: [{ id: 'gemini-3', name: 'Gemini 3' }] }], manualAgents: [] });
    vi.mocked(engineApi.chatModelOf).mockResolvedValue({ modelId: 'machine:d1:agy:gemini-3' });
    renderWithProviders(<ChatSurface conversationId="c1" />);
    expect(await screen.findByRole('button', { name: /Antigravity · Gemini 3 · studio/ })).toBeInTheDocument();
    expect(engineApi.chatModelOf).toHaveBeenCalledWith('koala', null);
    expect(screen.queryByText('No model')).not.toBeInTheDocument();
  });

  it('says it could not read the machines rather than that the machine the chat runs on is gone', async () => {
    machinesRead.error = new Error('Request failed with status code 500');
    const refetch = vi.fn(async () => undefined);
    machinesRead.refetch = refetch;
    vi.mocked(engineApi.chatModelOf).mockResolvedValue({ modelId: 'machine:d1:agy:gemini-3' });
    renderWithProviders(<ChatSurface conversationId="c1" />);
    const failure = await screen.findByRole('alert');
    expect(failure).toHaveTextContent('Koala could not read its machines: Request failed with status code 500');
    expect(screen.queryByText(/a machine that is gone/)).not.toBeInTheDocument();
    fireEvent.click(within(failure).getByRole('button', { name: 'Try again' }));
    expect(refetch).toHaveBeenCalled();
  });

  it('names the model the chat\'s agent runs on when the person picked none', async () => {
    vi.mocked(engineApi.chatModelOf).mockImplementation(async (agent: string) => (agent === 'koala' ? { modelId: 'm2' } : { problem: 'unasked' }));
    renderWithProviders(<ChatSurface conversationId="c1" />);
    expect(await screen.findByRole('button', { name: /m2-model/ })).toBeInTheDocument();
  });
});

describe('ChatSurface keeping how far its person has read a room', () => {
  const said = (id: string, content: string) => ({ id, role: 'user', content, at: AT, authorName: 'bo@example.com' });
  const holds = (messages: object[], over: object = {}) => vi.mocked(chatPackApi.getChatConversation).mockResolvedValue({ id: 'channel-p1', title: 'Shop', kind: 'channel', projectId: 'p1', messages, ...over } as never);
  const room = () => renderWithProviders(<ChatSurface conversationId="channel-p1" channel hideSidebar binding={{ projectId: 'p1' }} />);
  const arrives = () => act(() => socketHandlers.get('conversation-message')?.({ conversationId: 'channel-p1' }));
  const seen = vi.spyOn(document, 'visibilityState', 'get');
  const pageIs = (state: 'visible' | 'hidden') => act(() => {
    seen.mockReturnValue(state);
    document.dispatchEvent(new Event('visibilitychange'));
  });

  beforeEach(() => {
    seen.mockReturnValue('visible');
    vi.mocked(chatPackApi.markRoomRead).mockResolvedValue(undefined);
    vi.mocked(chatPackApi.patchChatConversation).mockResolvedValue({ id: 'channel-p1', title: 'Shop', messages: [] });
  });

  it('marks a room read up to its last message when it opens, and again as each message is seen', async () => {
    holds([said('m1', 'morning')]);
    room();
    await waitFor(() => expect(vi.mocked(chatPackApi.markRoomRead).mock.calls).toEqual([['channel-p1', 'm1']]));
    holds([said('m1', 'morning'), said('m2', 'anyone here?')]);
    arrives();
    await waitFor(() => expect(vi.mocked(chatPackApi.markRoomRead).mock.calls).toEqual([['channel-p1', 'm1'], ['channel-p1', 'm2']]));
    expect(screen.queryByTestId('since-last-here')).toBeNull();
  });

  it('marks nothing while the page is out of sight, and says on coming back what was missed', async () => {
    holds([said('m1', 'morning')]);
    room();
    await waitFor(() => expect(chatPackApi.markRoomRead).toHaveBeenCalledTimes(1));
    pageIs('hidden');
    holds([said('m1', 'morning'), said('m2', 'anyone here?')]);
    arrives();
    await waitFor(() => expect(screen.getByText('anyone here?')).toBeInTheDocument());
    expect(chatPackApi.markRoomRead).toHaveBeenCalledTimes(1);
    vi.mocked(chatPackApi.markRoomRead).mockResolvedValue({ at: AT, messageId: 'm2', messages: 1 });
    pageIs('visible');
    expect(await screen.findByTestId('since-last-here')).toHaveTextContent('1 message');
    expect(vi.mocked(chatPackApi.markRoomRead).mock.lastCall).toEqual(['channel-p1', 'm2']);
  });

  it('draws the line above the first message missed, and asks Koala in that room to catch its person up', async () => {
    vi.mocked(chatPackApi.markRoomRead).mockResolvedValue({ at: AT, messageId: 'm2', messages: 2 });
    holds([said('m1', 'morning'), said('m2', 'the price changed'), said('m3', 'to 12 euro')]);
    room();
    const line = await screen.findByTestId('since-last-here');
    expect(line).toHaveTextContent(/Since you were last here, .*: 2 messages\./);
    expect(line.compareDocumentPosition(screen.getByText('morning')) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    expect(line.compareDocumentPosition(screen.getByText('the price changed')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(within(line).getByRole('button', { name: 'Ask Koala to catch me up' }));
    await waitFor(() => expect(engineApi.startRun).toHaveBeenCalledWith(expect.objectContaining({ conversationId: 'channel-p1', message: 'Catch me up on the last 2 messages here, from “the price changed” on.' })));
  });

  it('offers no catching up to someone whose role may not ask Koala, and still says what was missed', async () => {
    useShellStore.getState().setUser({ id: 'cy', email: 'cy@example.com', permissions: { use: false } });
    vi.mocked(projectsApi.listProjects).mockResolvedValue([{ id: 'p1', name: 'Shop', can: ['see', 'message'] }] as never);
    vi.mocked(chatPackApi.markRoomRead).mockResolvedValue({ at: AT, messageId: 'm1', messages: 1 });
    holds([said('m1', 'morning')]);
    room();
    const line = await screen.findByTestId('since-last-here');
    expect(within(line).queryByRole('button')).toBeNull();
  });

  it('opens at the message its person looked for, marked and brought into view, once, and stays where they are when a message arrives', async () => {
    const broughtIntoView = vi.spyOn(HTMLElement.prototype, 'scrollIntoView');
    useSoughtStore.getState().look({ conversationId: 'channel-p1', messageId: 'm2' });
    holds([said('m1', 'morning'), said('m2', 'the price changed'), said('m3', 'to 12 euro')]);
    const opened = room();
    const mark = await screen.findByText('The message you looked for');
    expect(mark.compareDocumentPosition(screen.getByText('morning')) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    expect(mark.compareDocumentPosition(screen.getByText('the price changed')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(broughtIntoView.mock.contexts).toContain(mark);
    expect(useSoughtStore.getState().sought).toBeNull();
    expect(await screen.findByRole('button', { name: 'Jump to latest' })).toBeInTheDocument();
    opened.unmount();
    room();
    expect(await screen.findByText('the price changed')).toBeInTheDocument();
    expect(screen.queryByText('The message you looked for')).toBeNull();  });

  it('offers to jump to the latest once its person scrolls up, and takes them there when they ask', async () => {
    const high = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(2000);
    const shown = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(500);
    const wentTo = vi.spyOn(HTMLElement.prototype, 'scrollTo');
    try {
      holds([said('m1', 'morning'), said('m2', 'the price changed')]);
      room();
      const feed = await waitFor(() => {
        const holding = screen.getByText('the price changed').closest('.overflow-y-auto');
        if (!holding) throw new Error('the message is not in the feed yet');
        return holding;
      });
      expect(screen.queryByRole('button', { name: 'Jump to latest' })).toBeNull();
      fireEvent.scroll(feed, { target: { scrollTop: 1460 } });
      expect(screen.queryByRole('button', { name: 'Jump to latest' })).toBeNull();
      fireEvent.scroll(feed, { target: { scrollTop: 300 } });
      wentTo.mockClear();
      fireEvent.click(screen.getByRole('button', { name: 'Jump to latest' }));
      expect(wentTo.mock.contexts).toEqual([feed]);
      expect(wentTo.mock.calls).toEqual([[{ top: 2000, behavior: 'smooth' }]]);
      expect(screen.queryByRole('button', { name: 'Jump to latest' })).toBeNull();
    } finally {
      high.mockRestore();
      shown.mockRestore();
    }
  });

  it('says the message looked for is no longer there when it is not in the room', async () => {
    useSoughtStore.getState().look({ conversationId: 'channel-p1', messageId: 'gone' });
    holds([said('m1', 'morning')]);
    room();
    expect(await screen.findByText('The message you looked for is no longer in this room.')).toBeInTheDocument();
    expect(useSoughtStore.getState().sought).toBeNull();
  });

  it('says why how far they read could not be kept', async () => {
    vi.mocked(chatPackApi.markRoomRead).mockRejectedValue(new Error('the database is away'));
    holds([said('m1', 'morning')]);
    room();
    expect(await screen.findByText('Koala could not keep that you read this room: the database is away')).toBeInTheDocument();
  });

  it('marks nothing in a chat that is in no project', async () => {
    holds([said('m1', 'morning')], { projectId: undefined, kind: undefined });
    room();
    await waitFor(() => expect(screen.getByText('morning')).toBeInTheDocument());
    expect(chatPackApi.markRoomRead).not.toHaveBeenCalled();
  });
});

describe('who is typing in a room', () => {
  const inRoom = (over: object = {}) => {
    vi.mocked(chatPackApi.getChatConversation).mockResolvedValue({ id: 'channel-p1', title: 'Shop', kind: 'channel', projectId: 'p1', messages: [{ id: 'm1', role: 'user', content: 'morning', at: AT, authorName: 'bo@example.com' }], ...over } as never);
    return renderWithProviders(<ChatSurface conversationId="channel-p1" channel hideSidebar binding={{ projectId: 'p1' }} />);
  };
  const others = (...who: [string, string][]) => act(() => { useTypingStore.setState({ typing: who.map(([id, conversationId]) => ({ conversationId, personId: id, email: `${id}@example.com` })) }); });
  const types = (words: string) => {
    const box = screen.getByRole('textbox');
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: words } });
  };

  beforeEach(() => {
    saidNow.splice(0);
    connectionFollowers.clear();
    useTypingStore.setState({ typing: [] });
    vi.mocked(chatPackApi.patchChatConversation).mockResolvedValue({ id: 'channel-p1', title: 'Shop', messages: [] });
  });

  it('names whoever else is typing in this room, and neither its reader nor anyone in another', async () => {
    inRoom();
    await waitFor(() => expect(screen.getByText('morning')).toBeInTheDocument());
    others(['ann', 'channel-p1'], ['cy', 'another-room']);
    expect(screen.queryByTestId('typing')).toBeNull();
    others(['ann', 'channel-p1'], ['bo', 'channel-p1']);
    expect(screen.getByTestId('typing')).toHaveTextContent('bo@example.com is typing…');
    others();
    expect(screen.queryByTestId('typing')).toBeNull();
  });

  it('tells the room its reader is typing, again after the connection came back, and that they stopped as the page goes', async () => {
    const page = inRoom();
    await waitFor(() => expect(screen.getByText('morning')).toBeInTheDocument());
    types('about the price');
    expect(saidNow).toEqual([['say-typing', { conversationId: 'channel-p1', typing: true }]]);
    connectionFollowers.forEach((follower) => follower.connected());
    expect(saidNow).toHaveLength(2);
    page.unmount();
    expect(saidNow.at(-1)).toEqual(['say-typing', { conversationId: 'channel-p1', typing: false }]);
    expect(connectionFollowers.size).toBe(0);
  });

  it('tells nobody of typing in a chat that is on no project', async () => {
    inRoom({ projectId: undefined, kind: undefined });
    await waitFor(() => expect(screen.getByText('morning')).toBeInTheDocument());
    types('just for me');
    expect(saidNow).toEqual([]);
  });
});

describe('ChatSurface showing each message once', () => {
  it('shows a new chat\'s first message and its answer once each, before and after the chat has saved them', async () => {
    const saved: Record<string, unknown>[] = [];
    vi.mocked(chatPackApi.createChatConversation).mockResolvedValueOnce({ id: 'c-new', title: 'New conversation', messages: [] } as never);
    vi.mocked(chatPackApi.getChatConversation).mockImplementation(async (id: string) => ({ id, title: 'New conversation', messages: [...saved] }) as never);
    vi.mocked(engineApi.startRun).mockImplementation(async (input) => {
      saved.push({ ...(input.messageId ? { id: input.messageId } : {}), role: 'user', content: input.message, at: AT, runId: RUN_ID });
      return { runId: RUN_ID, agentSlug: 'koala', loopId: 'koala-chat' } as never;
    });
    renderWithProviders(<ChatSurface />);

    fireEvent.change(screen.getByPlaceholderText(/^Message/), { target: { value: 'howdy' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitForRunStarted();
    await waitFor(() => expect(chatPackApi.getChatConversation).toHaveBeenCalledWith('c-new'));
    expect(screen.getAllByText('howdy')).toHaveLength(1);

    saved.push({ role: 'assistant', content: 'Hi there', at: AT, runId: RUN_ID });
    const readsBefore = vi.mocked(chatPackApi.getChatConversation).mock.calls.length;
    emit({ type: 'content', delta: 'Hi there' }, { type: 'run.finished', outcome: 'ok' });
    await waitFor(() => expect(vi.mocked(chatPackApi.getChatConversation).mock.calls.length).toBeGreaterThan(readsBefore));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));

    expect(screen.getAllByText('howdy')).toHaveLength(1);
    expect(screen.getAllByText('Hi there')).toHaveLength(1);
  });
});

describe('History on the Chat page, where the sidebar listed the recent chats', () => {
  const PAGE = { title: 'Chat', about: 'You and Koala.' };
  const listed = (conversations: object[]) => vi.mocked(chatPackApi.listChatConversations).mockResolvedValue(conversations as never);
  const openHistory = async (title: string) => {
    fireEvent.click(screen.getByRole('button', { name: 'History' }));
    return within(screen.getByTestId('history-list-panel')).findByText(title);
  };
  afterEach(() => {
    listed([]);
    vi.mocked(groveApi.listLeaves).mockReset().mockResolvedValue([]);
  });

  it('opens a chat picked from it, and deletes one from it', async () => {
    listed([{ id: 'c1', title: 'First Chat', updatedAt: 'b' }, { id: 'c2', title: 'Second Chat', updatedAt: 'a' }]);
    const onConversationChange = vi.fn();
    renderWithProviders(<ChatSurface conversationId="c1" page={PAGE} onConversationChange={onConversationChange} />);
    fireEvent.click(await openHistory('Second Chat'));
    expect(onConversationChange).toHaveBeenCalledWith('c2');
    fireEvent.click(within(screen.getByTestId('history-list-panel')).getAllByRole('button', { name: 'Delete conversation' })[0]!);
    await waitFor(() => expect(chatPackApi.deleteChatConversation).toHaveBeenCalledWith('c1'));
  });

  it('moves to the next chat when the one open is deleted, and stays where it is when another is', async () => {
    listed([{ id: 'c1', title: 'First Chat', updatedAt: 'b' }, { id: 'c2', title: 'Second Chat', updatedAt: 'a' }]);
    const onConversationChange = vi.fn();
    renderWithProviders(<ChatSurface conversationId="c1" page={PAGE} onConversationChange={onConversationChange} />);
    await openHistory('Second Chat');
    const remove = () => within(screen.getByTestId('history-list-panel')).getAllByRole('button', { name: 'Delete conversation' });
    fireEvent.click(remove()[1]!);
    await waitFor(() => expect(chatPackApi.deleteChatConversation).toHaveBeenCalledWith('c2'));
    expect(onConversationChange).not.toHaveBeenCalled();
    fireEvent.click(remove()[0]!);
    await waitFor(() => expect(onConversationChange).toHaveBeenCalledWith('c2'));
  });

  it('opens a chat about a story at its story, never as a bare chat', async () => {
    listed([{ id: 'c1', title: 'A plain chat', updatedAt: 'b' }, { id: 'c9', title: 'On a story', updatedAt: 'a', kind: 'item', treeId: 't1', leafId: 'l1' }]);
    vi.mocked(groveApi.listLeaves).mockResolvedValue([{ id: 'l1', branchId: 'b1' }] as never);
    const onConversationChange = vi.fn();
    const onOpenStoryChat = vi.fn();
    renderWithProviders(<ChatSurface conversationId="c1" page={PAGE} onConversationChange={onConversationChange} onOpenStoryChat={onOpenStoryChat} />);
    const row = await openHistory('On a story');
    await waitFor(() => expect(groveApi.listLeaves).toHaveBeenCalled());
    await waitFor(() => { fireEvent.click(row); expect(onOpenStoryChat).toHaveBeenCalledWith('#/projects/t1/talk/story-l1'); });
    expect(onConversationChange).not.toHaveBeenCalledWith('c9');
  });

  it('says it could not read the stories a chat is on rather than opening it as a bare chat', async () => {
    listed([{ id: 'c1', title: 'A plain chat', updatedAt: 'b' }, { id: 'c9', title: 'On a story', updatedAt: 'a', kind: 'item', treeId: 't1', leafId: 'l1' }]);
    vi.mocked(groveApi.listLeaves).mockRejectedValue(new Error('Request failed with status code 500'));
    const onConversationChange = vi.fn();
    renderWithProviders(<ChatSurface conversationId="c1" page={PAGE} onConversationChange={onConversationChange} onOpenStoryChat={vi.fn()} />);
    const row = await openHistory('On a story');
    expect(await screen.findByText(/Koala could not read its stories: Request failed with status code 500/)).toBeInTheDocument();
    fireEvent.click(row);
    expect(onConversationChange).not.toHaveBeenCalledWith('c9');
  });
});

describe('ChatSurface following the address', () => {
  it('stops showing a conversation once the address no longer names it', async () => {
    vi.mocked(chatPackApi.listChatConversations).mockResolvedValue([{ id: 'c2', title: 'Latest', updatedAt: 'b' }] as never);
    vi.mocked(chatPackApi.getChatConversation).mockImplementation(async (id: string) => ({ id, title: id, messages: [{ role: 'user', content: `said in ${id}`, at: '2026-10-14T10:00:00.000Z' }] }) as never);
    const { rerender } = renderWithProviders(<ChatSurface conversationId="c1" />);
    expect(await screen.findByText('said in c1')).toBeInTheDocument();

    rerender(<QueryClientProvider client={queryClient}><ChatSurface /></QueryClientProvider>);
    expect(await screen.findByText('said in c2')).toBeInTheDocument();
    expect(screen.queryByText('said in c1')).not.toBeInTheDocument();
    vi.mocked(chatPackApi.listChatConversations).mockResolvedValue([]);
  });
});

describe('ChatSurface keeping what is typed', () => {
  function later<T>() {
    let settle: (value: T) => void = () => undefined;
    const promise = new Promise<T>((resolve) => { settle = resolve; });
    return { promise, settle };
  }

  it('keeps the words typed into a new chat while its conversation, agents and models arrive', async () => {
    const conversation = later<chatPackApi.ChatConversation>();
    const agents = later<agentsApi.Agent[]>();
    const models = later<modelsApi.ModelProvider[]>();
    const madeAgents = await vi.mocked(agentsApi.listAgents).getMockImplementation()!();
    const madeModels = await vi.mocked(modelsApi.listModels).getMockImplementation()!();
    vi.mocked(chatPackApi.createChatConversation).mockResolvedValueOnce({ id: 'c-new', title: 'New conversation', messages: [] } as never);
    vi.mocked(chatPackApi.getChatConversation).mockImplementation((id: string) => (id === 'c-new' ? conversation.promise : Promise.resolve({ id, title: id, messages: [] })) as never);
    vi.mocked(agentsApi.listAgents).mockReturnValueOnce(agents.promise);
    vi.mocked(modelsApi.listModels).mockReturnValueOnce(models.promise);
    renderWithProviders(<ChatSurface />);

    fireEvent.click(screen.getByRole('button', { name: 'New Chat' }));
    await waitFor(() => expect(chatPackApi.getChatConversation).toHaveBeenCalledWith('c-new'));
    fireEvent.change(screen.getByPlaceholderText(/^Message/), { target: { value: 'what runs on this GPU?' } });

    conversation.settle({ id: 'c-new', title: 'New conversation', messages: [] } as never);
    agents.settle(madeAgents);
    models.settle(madeModels);
    await waitFor(() => expect(screen.queryByText('Fetching this conversation…')).not.toBeInTheDocument());
    expect(await screen.findByPlaceholderText('Message Koala...')).toHaveValue('what runs on this GPU?');
    expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled();
  });
});
