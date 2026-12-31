import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import App from '../App';
import { router } from './router';
import { signedInShell } from '../test/signed-in';
import * as identityApi from '../features/instances/api/identity';
import * as clustersApi from '../features/infrastructure/api/clusters';
import * as credentialsApi from '../features/infrastructure/api/credentials';
import * as deploymentsApi from '../features/apps/api/deployments';
import * as authApi from '../features/platform/api';
import * as modelsApi from '../features/models/api';
import * as machinesApi from '../features/machines/api';
import * as chatPackApi from '../features/engine/api/chat-pack';
import type { ConversationNotice } from '../features/engine/api/chat-pack';
import * as groveApi from '../features/projects/api/grove';
import * as projectsApi from '../features/projects/api/projects';

vi.mock('../features/instances/api/identity', async (importOriginal) => (await import('../test/mocked-module')).withResolved(importOriginal<typeof identityApi>, { getMyInstance: { instance: null, servesTenants: true } }));
vi.mock('../features/infrastructure/api/clusters', async (importOriginal) => (await import('../test/mocked-module')).withMocked(importOriginal<typeof clustersApi>, 'listClusters'));
vi.mock('../features/infrastructure/api/credentials', async (importOriginal) => (await import('../test/mocked-module')).withMocked(importOriginal<typeof credentialsApi>, 'listProviders'));
vi.mock('../features/apps/api/deployments', async (importOriginal) => ({
  ...(await (await import('../test/mocked-module')).withMocked(importOriginal<typeof deploymentsApi>, 'listDeployments')),
  useAppCatalogue: vi.fn(() => ({ data: [{ id: 'wordpress', deploysFromSpec: false, uiDefaults: {}, hasDatabase: true, strategies: ['native'] }] })),
}));
vi.mock('../features/platform/api', async (importOriginal) => (await import('../test/mocked-module')).withMocked(importOriginal<typeof authApi>, 'getMe'));
vi.mock('../features/models/api', async (importOriginal) => (await import('../test/mocked-module')).withMocked(importOriginal<typeof modelsApi>, 'listModels', 'getDefaultModel'));
vi.mock('../features/machines/api', async (importOriginal) => (await import('../test/mocked-module')).withMocked(importOriginal<typeof machinesApi>, 'listLocalAgentDevices'));
vi.mock('../features/engine/api/chat-pack', async (importOriginal) => (await import('../test/mocked-module')).withMocked(importOriginal<typeof chatPackApi>, 'createChatConversation', 'getChatConversation', 'listChatConversations'));
vi.mock('../features/projects/api/grove', async (importOriginal) => (await import('../test/mocked-module')).withMocked(importOriginal<typeof groveApi>, 'listTrees', 'listBranches', 'listLeaves', 'listTreeTypes'));
vi.mock('../features/projects/api/projects', async (importOriginal) => (await import('../test/mocked-module')).withMocked(importOriginal<typeof projectsApi>, 'listProjects', 'createProject'));

vi.mock('../features/projects/components/Talk/index.js', () => ({
  default: ({ room, onRoom, onBoard }: { room?: string; onRoom: (room: string) => void; onBoard: (place?: { branchId: string; leafId?: string }) => void }) => (
    <div>
      <p>Talk in {room ?? 'general'}</p>
      <button type="button" onClick={() => onRoom('story-l1')}>the story&apos;s room</button>
      <button type="button" onClick={() => onRoom('general')}>the main room</button>
      <button type="button" onClick={() => onBoard({ branchId: 'b1', leafId: 'l1' })}>the story on the board</button>
      <button type="button" onClick={() => onBoard({ branchId: 'b1' })}>the epic on the board</button>
    </div>
  ),
}));
vi.mock('../features/projects/components/Board/index.js', () => ({
  default: ({ branchId, leafId }: { branchId?: string; leafId?: string }) => <p>Board at {[branchId, leafId].filter(Boolean).join('/') || 'everything'}</p>,
}));
vi.mock('../features/projects/components/Strip/ProjectStrip.js', () => ({ default: () => null }));

const at = () => router.state.location.pathname;
const landsAt = (address: string) => waitFor(() => expect(at()).toBe(address));
const goTo = (address: string) => act(async () => { await router.navigate({ to: address as never }); });
const goBack = () => act(async () => { router.history.back(); });

const open = async (address: string) => {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><App /></QueryClientProvider>);
  await screen.findByRole('button', { name: /^Home/ });
  await goTo(address);
};

beforeEach(() => {
  signedInShell();
  vi.mocked(modelsApi.listModels).mockResolvedValue([{ id: 'm1', name: 'qwen', source: 'deployment', kind: 'vllm', model: 'Qwen3 27B' } as modelsApi.ModelProvider]);
  vi.mocked(modelsApi.getDefaultModel).mockResolvedValue({ defaultModelId: 'm1', globalModelOverride: false });
  vi.mocked(machinesApi.listLocalAgentDevices).mockResolvedValue([]);
  vi.mocked(chatPackApi.listChatConversations).mockResolvedValue([]);
  vi.mocked(groveApi.listTrees).mockResolvedValue([{ id: 't-shop', name: 'Shop plan', projectIds: ['p-shop'] }] as never);
  vi.mocked(groveApi.listBranches).mockResolvedValue([]);
  vi.mocked(groveApi.listLeaves).mockResolvedValue([]);
  vi.mocked(groveApi.listTreeTypes).mockResolvedValue([]);
  vi.mocked(projectsApi.listProjects).mockResolvedValue([{ id: 'p-shop', name: 'Shop', can: ['see'] }] as never);
});

afterEach(() => goTo('/settings'));

describe('asking Koala from Home', () => {
  it('opens the chat made for the question', async () => {
    vi.mocked(chatPackApi.createChatConversation).mockResolvedValue({ id: 'c-new', title: 'New', messages: [] } as never);
    vi.mocked(chatPackApi.getChatConversation).mockResolvedValue({ id: 'c-new', title: 'New', messages: [] } as never);
    await open('/home');
    fireEvent.change(await screen.findByRole('textbox', { name: 'Ask Koala' }), { target: { value: 'what is running?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    await landsAt('/chat/c-new');
  });
});

describe('an app\'s addresses', () => {
  it('has each tab at its own address, and Overview at the app\'s', async () => {
    vi.mocked(deploymentsApi.listDeployments).mockResolvedValue([{ id: 'books', name: 'Books', appType: 'audiobookshelf', clusterId: 'c1', status: 'running' }] as never);
    await open('/apps/books');
    fireEvent.click(await screen.findByRole('tab', { name: 'Logs' }));
    await landsAt('/apps/books/logs');
    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }));
    await landsAt('/apps/books');
  });

  it('goes back from setting one up to choosing which', async () => {
    await open('/apps/new/wordpress');
    fireEvent.click(await screen.findByRole('button', { name: 'Back to Choose an app' }));
    await landsAt('/apps/new');
  });
});

describe('a project\'s addresses', () => {
  it('opens from the list, and goes back to it', async () => {
    await open('/projects');
    fireEvent.click(await within(screen.getByRole('main')).findByRole('heading', { name: 'Shop' }));
    await landsAt('/projects/p-shop');
    fireEvent.click(await screen.findByRole('button', { name: 'Back to Projects' }));
    await landsAt('/projects');
  });

  it('has each tab, room, epic and story at its own address, the main room at the project\'s', async () => {
    await open('/projects/p-shop');
    fireEvent.click(await screen.findByRole('button', { name: 'the story\'s room' }));
    await landsAt('/projects/p-shop/talk/story-l1');
    expect(await screen.findByText('Talk in story-l1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'the main room' }));
    await landsAt('/projects/p-shop');
    fireEvent.click(await screen.findByRole('button', { name: 'the epic on the board' }));
    await landsAt('/projects/p-shop/board/b1');
    expect(await screen.findByText('Board at b1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Talk' }));
    await landsAt('/projects/p-shop');
    fireEvent.click(await screen.findByRole('button', { name: 'the story on the board' }));
    await landsAt('/projects/p-shop/board/b1/l1');
    expect(await screen.findByText('Board at b1/l1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Board' }));
    await landsAt('/projects/p-shop/board');
    expect(await screen.findByText('Board at everything')).toBeInTheDocument();
  });

  it('takes the address of a project\'s plan for the project\'s, leaving Back to go where the person was', async () => {
    await open('/machines');
    await goTo('/projects/t-shop');
    await landsAt('/projects/p-shop');
    await goBack();
    await landsAt('/machines');
  });

  it('goes to the project just made, and back to the list from making none', async () => {
    vi.mocked(projectsApi.createProject).mockResolvedValue({ id: 'p-shop' });
    await open('/projects/new');
    fireEvent.click(await screen.findByRole('button', { name: 'Back to Projects' }));
    await landsAt('/projects');
    await goTo('/projects/new');
    fireEvent.click(await screen.findByRole('radio', { name: /repository you already have/ }));
    fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'Shop' } });
    fireEvent.change(screen.getByPlaceholderText('e.g. internal-dashboard'), { target: { value: 'shop' } });
    fireEvent.click(screen.getByRole('button', { name: 'Make the project' }));
    await landsAt('/projects/p-shop');
  });
});

describe('going somewhere from the sidebar', () => {
  it.each([
    ['a project listed there', 'Shop plan', '/projects/p-shop'],
    ['a page of its own', 'Apps', '/apps'],
  ])('opens %s, and Back returns to the page the person was on', async (_, name, address) => {
    await open('/machines');
    fireEvent.click(await screen.findByRole('button', { name }));
    await landsAt(address);
    await goBack();
    await landsAt('/machines');
  });
});

describe('leaving the Chat page for what a chat is about', () => {
  const notice = (text: string, actions: ConversationNotice['actions'], refs: ConversationNotice['refs']) => ({ id: text, role: 'notice', content: text, at: '2026-12-28T10:00:00.000Z', notice: { key: text, kind: 'leaf-failed', text, actions, refs } satisfies ConversationNotice });

  beforeEach(() => {
    vi.mocked(chatPackApi.getChatConversation).mockImplementation(async (id) => ({
      id,
      title: id === 'c1' ? 'About the shop' : 'Another chat',
      messages: id === 'c1' ? [notice('The plan is ready.', ['open-tree'], { treeId: 'p-shop' }), notice('The story is done.', ['open-story'], { treeId: 'p-shop', branchId: 'b1', leafId: 'l1' })] : [],
    }) as never);
    vi.mocked(chatPackApi.listChatConversations).mockResolvedValue([
      { id: 'c1', title: 'About the shop', updatedAt: 'c' },
      { id: 'c2', title: 'Another chat', updatedAt: 'b' },
      { id: 'c9', title: 'On a story', updatedAt: 'a', kind: 'item', treeId: 'p-shop', leafId: 'l1' },
    ] as never);
    vi.mocked(groveApi.listLeaves).mockResolvedValue([{ id: 'l1', branchId: 'b1' }] as never);
  });

  it.each([
    ['Open its board', '/projects/p-shop/board'],
    ['Open the story', '/projects/p-shop/board/b1/l1'],
  ])('opens %s, and Back returns to the chat', async (way, address) => {
    await open('/chat/c1');
    fireEvent.click(await screen.findByRole('button', { name: way }));
    await landsAt(address);
    await goBack();
    await landsAt('/chat/c1');
  });

  it('opens a chat on a story in the story\'s room, and Back returns to the chat', async () => {
    await open('/chat/c1');
    fireEvent.click(await screen.findByRole('button', { name: 'History' }));
    await within(await screen.findByTestId('history-list-panel')).findByText('On a story');
    await waitFor(() => { fireEvent.click(screen.getByText('On a story')); expect(window.location.hash).toBe('#/projects/p-shop/talk/story-l1'); });
    await landsAt('/projects/p-shop/talk/story-l1');
    await goBack();
    await landsAt('/chat/c1');
  });

  it('gives another chat picked from History its own address, and Back returns to the one before', async () => {
    await open('/chat/c1');
    fireEvent.click(await screen.findByRole('button', { name: 'History' }));
    fireEvent.click(await within(await screen.findByTestId('history-list-panel')).findByText('Another chat'));
    await landsAt('/chat/c2');
    await goBack();
    await landsAt('/chat/c1');
  });
});
