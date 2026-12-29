import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useShellStore, type ViewName } from '../features/platform/stores/shell';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import Sidebar from './Sidebar';
import * as chatPackApi from '../features/engine/api/chat-pack.js';
import * as groveApi from '../features/projects/api/grove.js';
import * as platformApi from '../features/platform/api';

vi.mock('../features/engine/api/chat-pack.js', async (importOriginal) => ({
  ...(await importOriginal<typeof chatPackApi>()),
  listChatConversations: vi.fn(),
  deleteChatConversation: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../features/projects/api/grove.js', async (importOriginal) => ({
  ...(await importOriginal<typeof groveApi>()),
  listTrees: vi.fn().mockResolvedValue([]),
  listLeaves: vi.fn().mockResolvedValue([]),
}));

const { fetchedRunning } = vi.hoisted(() => ({ fetchedRunning: vi.fn(async () => ({ items: [], bench: { paused: false }, keeper: { paused: false, held: 0 } })) }));

vi.mock('../features/infrastructure/api/running', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getRunning: fetchedRunning,
}));

vi.mock('../features/platform/api', async (importOriginal) => ({
  ...(await importOriginal<typeof platformApi>()),
  projectsOnPlace: vi.fn().mockResolvedValue(null),
}));

afterEach(() => {
  window.location.hash = '';
});

const createTestQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });

const setup = (init: {
  view?: ViewName; koalaOpen?: boolean; projectsOpen?: boolean; uses?: boolean;
} = {}) => {
  useShellStore.getState().setUser({ id: 'u1', email: 'u@example.com', permissions: { use: init.uses ?? true } });
  useShellStore.setState({
    view: init.view ?? 'chat',
    koalaOpen: init.koalaOpen ?? true,
    projectsOpen: init.projectsOpen ?? true,
  });
  const onLogout = vi.fn();
  const qc = createTestQueryClient();
  render(
    <QueryClientProvider client={qc}>
      <Sidebar onLogout={onLogout} />
    </QueryClientProvider>
  );
  return {
    onLogout,
    view: () => useShellStore.getState().view,
    koalaOpen: () => useShellStore.getState().koalaOpen,
    projectsOpen: () => useShellStore.getState().projectsOpen,
  };
};

describe('the sidebar when the Koala cannot read what it lists', () => {
  const failure = () => new Error('Request failed with status code 500');
  const saysAndRetries = async (what: string) => {
    const notice = (await screen.findAllByRole('alert')).find((one) => one.textContent?.includes(`Koala could not read its ${what}: Request failed with status code 500`));
    expect(notice, `no notice says the ${what} could not be read`).toBeDefined();
    fireEvent.click(within(notice!).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryAllByRole('alert').filter((one) => one.textContent?.includes(`its ${what}:`))).toHaveLength(0));
  };

  it('says it could not read the recent chats rather than listing none', async () => {
    vi.mocked(chatPackApi.listChatConversations).mockRejectedValueOnce(failure()).mockResolvedValue([]);
    setup();
    await saysAndRetries('recent chats');
  });

  it('says it could not read the projects rather than listing none', async () => {
    vi.mocked(chatPackApi.listChatConversations).mockResolvedValue([]);
    vi.mocked(groveApi.listTrees).mockRejectedValueOnce(failure()).mockResolvedValue([]);
    setup();
    await saysAndRetries('projects');
  });

  it('says it could not read the stories a recent chat is on rather than sending it to a bare chat', async () => {
    vi.mocked(chatPackApi.listChatConversations).mockResolvedValue([{ id: 'c1', title: 'On a story', kind: 'item', treeId: 't1', leafId: 'l1' } as never]);
    vi.mocked(groveApi.listLeaves).mockRejectedValueOnce(failure()).mockResolvedValue([]);
    setup();
    await saysAndRetries('stories');
  });

  it('says it could not read where the projects its person is on are rather than leaving the link out', async () => {
    vi.mocked(chatPackApi.listChatConversations).mockResolvedValue([]);
    vi.mocked(platformApi.projectsOnPlace).mockRejectedValueOnce(failure()).mockResolvedValue(null);
    setup();
    await saysAndRetries('place of the projects you are on');
  });

  it('says it could not read its running work rather than showing as if nothing runs', async () => {
    vi.mocked(chatPackApi.listChatConversations).mockResolvedValue([]);
    fetchedRunning.mockRejectedValueOnce(failure());
    setup();
    await saysAndRetries('running work');
  });
});

describe('the projects its person is on elsewhere', () => {
  it('links to root\'s list of the projects they are on, when this Koala signs in through root', async () => {
    vi.mocked(platformApi.projectsOnPlace).mockResolvedValue('https://app.example.com/#/projects-on');
    setup();
    expect((await screen.findByRole('link', { name: 'Projects you\'re on' })).getAttribute('href')).toBe('https://app.example.com/#/projects-on');
  });

  it('offers no such link where there is no root to keep them', async () => {
    vi.mocked(platformApi.projectsOnPlace).mockResolvedValue(null);
    setup();
    await waitFor(() => expect(platformApi.projectsOnPlace).toHaveBeenCalled());
    expect(screen.queryByRole('link', { name: 'Projects you\'re on' })).toBeNull();
  });
});

describe('what a collaborator\'s nav offers', () => {
  it('offers only the projects they are on, and asks this Koala for nothing else', async () => {
    vi.mocked(groveApi.listTrees).mockResolvedValue([{ id: 't1', name: 'Shop', branchCount: 2 } as Awaited<ReturnType<typeof groveApi.listTrees>>[number]]);
    vi.mocked(chatPackApi.listChatConversations).mockClear();
    fetchedRunning.mockClear();
    setup({ uses: false, view: 'projects' });
    expect(await screen.findByRole('button', { name: /Shop/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Projects/ })).toBeInTheDocument();
    for (const owners of [/^Chat/, /Studio/, /Infrastructure/, /Machines/, /Cloud providers/, /Settings/]) expect(screen.queryByRole('button', { name: owners })).toBeNull();
    expect(chatPackApi.listChatConversations).not.toHaveBeenCalled();
    expect(fetchedRunning).not.toHaveBeenCalled();
    vi.mocked(groveApi.listTrees).mockResolvedValue([]);
  });
});

describe('what the nav offers', () => {
  it('is titled Koala, and says nothing of an older name', () => {
    setup();
    expect(screen.getByRole('heading', { name: 'Koala' })).toBeInTheDocument();
    expect(screen.queryByText(/no wrinkles/i)).toBeNull();
    expect(screen.queryByText('Platform Operations')).toBeNull();
  });

  it('renders the Koala entries', () => {
    setup();
    for (const label of ['Chat', 'Projects', 'Apps', 'Studio', 'Agents', 'Tools', 'Procedures', 'Tree Types', 'Extensions', 'Models', 'Infrastructure', 'Machines', 'Settings']) {
      expect(screen.getByText(label), label).toBeInTheDocument();
    }
    expect(screen.queryByText('Cloud providers')).toBeNull();
  });

  it('lists Projects above Chat, then Apps and today\'s other places, and Studio and Settings below a line', () => {
    setup();
    const nav = screen.getByRole('navigation', { name: 'Main' });
    const places = ['Projects', 'Chat', 'Apps', 'Machines', 'Infrastructure', 'Studio', 'Settings'];
    expect(within(nav).getAllByRole('button').map((button) => button.textContent ?? '').filter((label) => places.includes(label))).toEqual(places);
    const line = within(nav).getByRole('separator');
    expect(within(nav).getByRole('button', { name: 'Infrastructure' }).compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(line.compareDocumentPosition(within(nav).getByRole('button', { name: 'Studio' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('opens Settings from the menu', () => {
    const { view } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(view()).toBe('settings');
    expect(window.location.hash).toBe('#/settings');
  });

  it('says which entry is the page the person is on', () => {
    setup({ view: 'settings' });
    expect(screen.getByRole('button', { name: 'Settings' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: 'Machines' })).not.toHaveAttribute('aria-current');
  });

  it('claims nothing about whether the system is up, since nothing here checks it', () => {
    setup();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    expect(screen.queryByText(/online/i)).toBeNull();
  });

  it('says who is signed in beside Sign out, in those words', () => {
    setup();
    const foot = screen.getByRole('group', { name: 'Signed in' });
    expect(within(foot).getByText('u@example.com')).toBeInTheDocument();
    expect(within(foot).getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    expect(screen.queryByText(/log out/i)).toBeNull();
  });

  it('has no Forest group, and no entries for the pages folded elsewhere', () => {
    setup();
    for (const gone of ['Forest', 'VPS Catalog', 'Nginx Router', 'Temporal', 'Cloud Accounts', 'Security']) expect(screen.queryByText(gone), gone).toBeNull();
  });

  it('keeps Recent Chats hidden when Chat is collapsed, but leaves Studio\'s entries visible — they are not nested under Chat', async () => {
    vi.mocked(chatPackApi.listChatConversations).mockResolvedValue([
      { id: 'c-1', title: 'Some Chat', messageCount: 1, updatedAt: '2026-08-26T00:00:00Z', messages: [] },
    ]);

    setup({ view: 'chat', koalaOpen: false });

    expect(screen.queryByText('Some Chat')).not.toBeInTheDocument();
    expect(screen.getByText('Agents')).toBeInTheDocument();
    expect(screen.getByText('Tree Types')).toBeInTheDocument();
  });

  it('keeps the tree list hidden when the Projects group is collapsed', () => {
    vi.mocked(groveApi.listTrees).mockResolvedValue([
      { id: 't-1', name: 'Odoo Rollout', type: 'default', branchCount: 3, updatedAt: '2026-08-26T00:00:00Z' },
    ]);
    setup({ view: 'projects', projectsOpen: false });
    expect(screen.queryByText('Odoo Rollout')).not.toBeInTheDocument();
  });
});

describe('what clicking does', () => {
  it('navigates to Projects, and to each of Studio\'s concepts by its own address', () => {
    const { view } = setup();
    fireEvent.click(screen.getByText('Projects'));
    expect(view()).toBe('projects');
    for (const [label, path] of [['Agents', 'agents'], ['Tools', 'tools'], ['Procedures', 'procedures'], ['Tree Types', 'tree-types'], ['Extensions', 'extensions']]) {
      fireEvent.click(screen.getByText(label!));
      expect(view(), label).toBe('studio');
      expect(window.location.hash, label).toBe(`#/studio/${path}`);
    }
  });

  it('opens Models as a place of its own, no longer under Studio', () => {
    const { view } = setup();
    fireEvent.click(screen.getByText('Models'));
    expect(view()).toBe('models');
    expect(window.location.hash).toBe('#/models');
  });

  it('navigates to a page by its id', () => {
    const { view } = setup();
    fireEvent.click(screen.getByText('Machines'));
    expect(view()).toBe('machines');
  });

  it('signs out', () => {
    const { onLogout } = setup();
    fireEvent.click(screen.getByText('Sign out'));
    expect(onLogout).toHaveBeenCalled();
  });

  it('navigating into Chat from elsewhere lands on chat with the group open', () => {
    const { view, koalaOpen } = setup({ view: 'settings', koalaOpen: false });
    fireEvent.click(screen.getByText('Chat'));
    expect(view()).toBe('chat');
    expect(koalaOpen()).toBe(true);
  });

  it('clicking Chat again while already on chat collapses the group instead of re-navigating', () => {
    const { view, koalaOpen } = setup({ view: 'chat', koalaOpen: true });
    fireEvent.click(screen.getByText('Chat'));
    expect(view()).toBe('chat');
    expect(koalaOpen()).toBe(false);
    fireEvent.click(screen.getByText('Chat'));
    expect(koalaOpen()).toBe(true);
  });

  it('navigating into Projects from elsewhere lands on projects with the group open', () => {
    const { view, projectsOpen } = setup({ view: 'settings', projectsOpen: false });
    fireEvent.click(screen.getByText('Projects'));
    expect(view()).toBe('projects');
    expect(projectsOpen()).toBe(true);
  });

  it('clicking Projects again while already on projects collapses the group instead of re-navigating', () => {
    const { view, projectsOpen } = setup({ view: 'projects', projectsOpen: true });
    fireEvent.click(screen.getByText('Projects'));
    expect(view()).toBe('projects');
    expect(projectsOpen()).toBe(false);
  });
});

describe('what the current view looks like', () => {
  it('marks the active entry, so you can tell where you are', () => {
    window.location.hash = '#/studio/tools'
    setup({ view: 'studio' });
    expect(screen.getByText('Tools').className).toMatch(/bg-\[var\(--bark-600\)\]/);
    expect(screen.getByText('Tree Types').className).not.toMatch(/bg-\[var\(--bark-600\)\]/);
  });

  it('has one Infrastructure entry where Clusters, Applications, Services, Monitoring and Running were', () => {
    const { view } = setup();
    for (const gone of ['Clusters', 'Applications', 'Services', 'Monitoring', 'Running']) expect(screen.queryByText(gone), gone).toBeNull();
    fireEvent.click(screen.getByText('Infrastructure'));
    expect(view()).toBe('infrastructure');
    expect(window.location.hash).toBe('#/infrastructure');
  });

  it('marks the active page too', () => {
    setup({ view: 'settings' });
    expect(screen.getByText('Settings').closest('button')?.className).toMatch(/bg-\[var\(--leaf-stem\)\]/);
    expect(screen.getByText('Machines').closest('button')?.className).not.toMatch(/bg-\[var\(--leaf-stem\)\]/);
  });

  it('renders recent chat conversations under Chat when on chat view', async () => {
    vi.mocked(chatPackApi.listChatConversations).mockResolvedValue([
      { id: 'c-1', title: 'Production Cluster Migration', messageCount: 4, updatedAt: '2026-08-26T00:00:00Z', messages: [] },
      { id: 'c-2', title: 'Spec Configuration', messageCount: 2, updatedAt: '2026-08-26T01:00:00Z', messages: [] },
    ]);

    setup({ view: 'chat' });

    expect(await screen.findByText('Production Cluster Migration')).toBeInTheDocument();
    expect(screen.getByText('Spec Configuration')).toBeInTheDocument();
  });

  it('marks the conversation matching the URL hash as active, not the wrong one', async () => {
    vi.mocked(chatPackApi.listChatConversations).mockResolvedValue([
      { id: 'c-1', title: 'First Chat', messageCount: 1, updatedAt: '2026-08-26T00:00:00Z', messages: [] },
      { id: 'c-2', title: 'Second Chat', messageCount: 1, updatedAt: '2026-08-26T00:00:00Z', messages: [] },
    ]);
    window.location.hash = '#/chat/c-2';

    setup({ view: 'chat' });

    await screen.findByText('Second Chat');
    expect(screen.getByText('Second Chat').closest('button')!.className).toMatch(/bg-\[var\(--bark-600\)\]/);
    expect(screen.getByText('First Chat').closest('button')!.className).not.toMatch(/bg-\[var\(--bark-600\)\]/);
  });
});

describe('deleting a conversation', () => {
  it('deletes it and navigates away when it was the one open', async () => {
    vi.mocked(chatPackApi.listChatConversations).mockResolvedValue([
      { id: 'c-1', title: 'Old Chat', messageCount: 1, updatedAt: '2026-08-26T00:00:00Z', messages: [] },
    ]);
    window.location.hash = '#/chat/c-1';

    setup({ view: 'chat' });
    await screen.findByText('Old Chat');

    fireEvent.click(screen.getByLabelText('Delete conversation'));

    await waitFor(() => expect(chatPackApi.deleteChatConversation).toHaveBeenCalledWith('c-1'));
    await waitFor(() => expect(window.location.hash).toBe('#/chat'));
  });

  it('leaves the current view alone when the deleted conversation was not the active one', async () => {
    vi.mocked(chatPackApi.listChatConversations).mockResolvedValue([
      { id: 'c-1', title: 'Not Active', messageCount: 1, updatedAt: '2026-08-26T00:00:00Z', messages: [] },
    ]);
    window.location.hash = '#/chat/some-other-id';

    setup({ view: 'chat' });
    await screen.findByText('Not Active');

    fireEvent.click(screen.getByLabelText('Delete conversation'));

    await waitFor(() => expect(chatPackApi.deleteChatConversation).toHaveBeenCalledWith('c-1'));
    expect(window.location.hash).toBe('#/chat/some-other-id');
  });
});

describe('the tree list under Projects', () => {
  it('renders trees and navigates to one by hash on click', async () => {
    vi.mocked(groveApi.listTrees).mockResolvedValue([
      { id: 't-1', name: 'Odoo Rollout', type: 'default', branchCount: 3, updatedAt: '2026-08-26T00:00:00Z' },
    ]);

    setup({ view: 'projects' });

    await screen.findByText('Odoo Rollout');
    fireEvent.click(screen.getByText('Odoo Rollout'));

    expect(window.location.hash).toBe('#/projects/tree/t-1');
  });

  it('marks the tree matching the URL hash as active', async () => {
    vi.mocked(groveApi.listTrees).mockResolvedValue([
      { id: 't-1', name: 'Tree One', type: 'default', branchCount: 1, updatedAt: '2026-08-26T00:00:00Z' },
      { id: 't-2', name: 'Tree Two', type: 'default', branchCount: 1, updatedAt: '2026-08-26T00:00:00Z' },
    ]);
    window.location.hash = '#/projects/tree/t-2';

    setup({ view: 'projects' });

    await screen.findByText('Tree Two');
    expect(screen.getByText('Tree Two').closest('button')!.className).toMatch(/bg-\[var\(--bark-600\)\]/);
    expect(screen.getByText('Tree One').closest('button')!.className).not.toMatch(/bg-\[var\(--bark-600\)\]/);
  });

  it('updates the active tree when another tree is clicked while already on projects', async () => {
    vi.mocked(groveApi.listTrees).mockResolvedValue([
      { id: 't-1', name: 'Tree One', type: 'default', branchCount: 1, updatedAt: '2026-08-26T00:00:00Z' },
      { id: 't-2', name: 'Tree Two', type: 'default', branchCount: 1, updatedAt: '2026-08-26T00:00:00Z' },
    ]);
    window.location.hash = '#/projects/tree/t-2';

    setup({ view: 'projects' });

    await screen.findByText('Tree Two');
    expect(screen.getByText('Tree Two').closest('button')!.className).toMatch(/bg-\[var\(--bark-600\)\]/);

    fireEvent.click(screen.getByText('Tree One'));

    expect(window.location.hash).toBe('#/projects/tree/t-1');
    expect(screen.getByText('Tree One').closest('button')!.className).toMatch(/bg-\[var\(--bark-600\)\]/);
    expect(screen.getByText('Tree Two').closest('button')!.className).not.toMatch(/bg-\[var\(--bark-600\)\]/);
  });

  it('stays out of the way when there are no trees', () => {
    setup({ view: 'projects' });
    expect(screen.queryByText(/branch/i)).not.toBeInTheDocument();
  });
});
