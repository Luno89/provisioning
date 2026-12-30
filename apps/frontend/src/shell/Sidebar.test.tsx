import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useShellStore, type ViewName } from '../features/platform/stores/shell';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import Sidebar from './Sidebar';
import * as chatPackApi from '../features/engine/api/chat-pack.js';
import * as groveApi from '../features/projects/api/grove.js';
import * as talkApi from '../features/projects/api/talk';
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

vi.mock('../features/projects/api/talk', async (importOriginal) => ({
  ...(await importOriginal<typeof talkApi>()),
  getTalk: vi.fn(async () => ({ projects: [] })),
}));

const needing = (count: number, unread: Array<{ what: string; why: string }> = []) => ({
  needsYou: { count, lines: Array.from({ length: count }, (_, at) => ({ id: `egress-${at}`, kind: 'egress' as const, behind: { since: 'then', reason: 'why' } })), unread },
  checkedAt: 'now',
});

const { fetchedHome, fetchedRunning } = vi.hoisted(() => ({
  fetchedHome: vi.fn(),
  fetchedRunning: vi.fn(async () => ({ items: [], bench: { paused: false }, keeper: { paused: false, held: 0 } })),
}));

vi.mock('../features/home/api/home', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getHome: fetchedHome,
}));

vi.mock('../features/infrastructure/api/running', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getRunning: fetchedRunning,
}));

beforeEach(() => { fetchedHome.mockReset().mockResolvedValue(needing(0)); });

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
  view?: ViewName; projectsOpen?: boolean; uses?: boolean;
} = {}) => {
  useShellStore.getState().setUser({ id: 'u1', email: 'u@example.com', permissions: { use: init.uses ?? true } });
  useShellStore.setState({
    view: init.view ?? 'chat',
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

  it('says it could not read the projects rather than listing none', async () => {
    vi.mocked(groveApi.listTrees).mockRejectedValueOnce(failure()).mockResolvedValue([]);
    setup();
    await saysAndRetries('projects');
  });

  it('says it could not read where the projects its person is on are rather than leaving the link out', async () => {
    vi.mocked(platformApi.projectsOnPlace).mockRejectedValueOnce(failure()).mockResolvedValue(null);
    setup();
    await saysAndRetries('place of the projects you are on');
  });

  it('says it could not read what needs the person rather than showing as if nothing does', async () => {
    fetchedHome.mockRejectedValueOnce(failure());
    setup();
    await saysAndRetries('list of what needs you');
  });
});

describe('the count on Home', () => {
  it('is how many things need the person, and is not there when nothing does', async () => {
    fetchedHome.mockResolvedValue(needing(4));
    setup();
    expect(await screen.findByLabelText('4 need you')).toHaveTextContent('4');
    expect(screen.getByRole('button', { name: /^Home/ })).toContainElement(screen.getByLabelText('4 need you'));
  });

  it('shows no count when nothing needs the person', async () => {
    setup();
    await waitFor(() => expect(fetchedHome).toHaveBeenCalled());
    expect(screen.queryByLabelText(/need you/)).toBeNull();
  });

  it('says the count may be short when a part of it could not be read', async () => {
    fetchedHome.mockResolvedValue(needing(1, [{ what: 'what is broken or failed', why: 'the clusters did not answer' }]));
    setup();
    expect(await screen.findByLabelText('1 needs you, and not everything could be read')).toHaveTextContent('1+');
  });

  it('counts nothing of what runs: that is on Home, under Running now', async () => {
    setup();
    await waitFor(() => expect(fetchedHome).toHaveBeenCalled());
    expect(fetchedRunning).not.toHaveBeenCalled();
    expect(screen.queryByLabelText(/running/)).toBeNull();
  });
});

describe('the projects its person is on elsewhere', () => {
  it('links to root\'s list of the projects they are on, when this Koala signs in through root', async () => {
    vi.mocked(platformApi.projectsOnPlace).mockResolvedValue('https://app.example.com/#/projects-on');
    setup();
    expect((await screen.findByRole('link', { name: 'Everything shared with you' })).getAttribute('href')).toBe('https://app.example.com/#/projects-on');
    expect(screen.queryByText('Projects you\'re on')).toBeNull();
  });

  it('offers no such link where there is no root to keep them', async () => {
    vi.mocked(platformApi.projectsOnPlace).mockResolvedValue(null);
    setup();
    await waitFor(() => expect(platformApi.projectsOnPlace).toHaveBeenCalled());
    expect(screen.queryByRole('link', { name: 'Everything shared with you' })).toBeNull();
  });
});

describe('what its person has not read', () => {
  const unread = (id: string, count: number, named = 0) => ({ id, name: id, unread: count, named, rooms: [] });
  const tree = (id: string, name: string, project: string) => ({ id, name, type: 'default', branchCount: 7, updatedAt: '2026-08-26T00:00:00Z', projectIds: [project] });

  beforeEach(() => {
    vi.mocked(groveApi.listTrees).mockResolvedValue([tree('t1', 'Shop', 'p1'), tree('t2', 'Books', 'p2')]);
    vi.mocked(talkApi.getTalk).mockResolvedValue({ projects: [unread('p1', 2, 1), unread('p2', 0), unread('p3', 4)] });
  });
  afterEach(() => {
    vi.mocked(groveApi.listTrees).mockResolvedValue([]);
    vi.mocked(talkApi.getTalk).mockResolvedValue({ projects: [] });
  });

  it('is counted beside each project, and on Projects for those not listed under it', async () => {
    setup();
    expect(await screen.findByRole('button', { name: 'Shop 2 unread, 1 names you' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Books ?7$/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Projects 4 unread' })).toBeInTheDocument();
  });

  it('is counted on Projects for all of them while the list is closed', async () => {
    setup({ projectsOpen: false });
    expect(await screen.findByRole('button', { name: 'Projects 6 unread, 1 names you' })).toBeInTheDocument();
  });

  it('says it could not read the counts rather than showing everything as read', async () => {
    vi.mocked(talkApi.getTalk).mockRejectedValueOnce(new Error('Request failed with status code 500'));
    setup();
    expect(await screen.findByText(/Koala could not read its unread messages: Request failed with status code 500/)).toBeInTheDocument();
  });
});

describe('what a collaborator\'s nav offers', () => {
  it('offers only the projects they are on, and asks this Koala for nothing else', async () => {
    vi.mocked(groveApi.listTrees).mockResolvedValue([{ id: 't1', name: 'Shop', type: 'default', branchCount: 2, updatedAt: '2026-08-26T00:00:00Z', projectIds: ['p-shop'] }]);
    vi.mocked(chatPackApi.listChatConversations).mockClear();
    fetchedRunning.mockClear();
    setup({ uses: false, view: 'projects' });
    expect(await screen.findByRole('button', { name: /Shop/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Projects/ })).toBeInTheDocument();
    for (const owners of [/^Home/, /^Chat/, /Agents/, /Infrastructure/, /Machines/, /Cloud providers/, /Settings/]) expect(screen.queryByRole('button', { name: owners })).toBeNull();
    expect(chatPackApi.listChatConversations).not.toHaveBeenCalled();
    expect(fetchedRunning).not.toHaveBeenCalled();
    expect(fetchedHome).not.toHaveBeenCalled();
    vi.mocked(groveApi.listTrees).mockResolvedValue([]);
  });
});

describe('who sees a person\'s sign-ins to this Koala', () => {
  const said = 'This Koala\'s owner sees when, and from which device and address, you sign in here. Each sign-in stays visible to them for a year, also after you leave.';

  it('tells someone it is shared with that its owner sees them', async () => {
    setup({ uses: false, view: 'projects' });
    expect(await screen.findByText(said)).toBeInTheDocument();
  });

  it('tells its owner nothing of the kind', () => {
    setup();
    expect(screen.queryByText(said)).toBeNull();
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
    for (const label of ['Home', 'Chat', 'Projects', 'Apps', 'Agents', 'Models', 'Machines', 'Settings']) {
      expect(screen.getByText(label), label).toBeInTheDocument();
    }
    for (const gone of ['Infrastructure', 'Cloud providers', 'Studio', 'Tools', 'Procedures', 'Tree Types', 'Extensions']) expect(screen.queryByText(gone), gone).toBeNull();
  });

  it('lists Home first, Projects above Chat, then Apps, Models and Machines, and Agents and Settings below a line', () => {
    setup();
    const nav = screen.getByRole('navigation', { name: 'Main' });
    const places = ['Home', 'Projects', 'Chat', 'Apps', 'Models', 'Machines', 'Agents', 'Settings'];
    expect(within(nav).getAllByRole('button').map((button) => button.textContent ?? '').filter((label) => places.includes(label))).toEqual(places);
    const line = within(nav).getByRole('separator');
    expect(within(nav).getByRole('button', { name: 'Machines' }).compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(line.compareDocumentPosition(within(nav).getByRole('button', { name: 'Agents' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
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

  it('lists no chats under Chat, reads none, and offers no new chat or delete there: the Chat page has History and New chat', async () => {
    vi.mocked(chatPackApi.listChatConversations).mockResolvedValue([
      { id: 'c-1', title: 'Some Chat', messageCount: 1, updatedAt: '2026-08-26T00:00:00Z', messages: [] },
    ]);
    window.location.hash = '#/chat/c-1';

    setup({ view: 'chat' });

    expect(await screen.findByRole('button', { name: 'Chat' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByText('Agents')).toBeInTheDocument();
    expect(chatPackApi.listChatConversations).not.toHaveBeenCalled();
    expect(screen.queryByText('Some Chat')).not.toBeInTheDocument();
    for (const gone of ['Recent Chats', 'New chat', 'Delete conversation']) expect(screen.queryByText(gone) ?? screen.queryByLabelText(gone), gone).toBeNull();
  });

  it('keeps the tree list hidden when the Projects group is collapsed', () => {
    vi.mocked(groveApi.listTrees).mockResolvedValue([
      { id: 't-1', name: 'Odoo Rollout', type: 'default', branchCount: 3, updatedAt: '2026-08-26T00:00:00Z', projectIds: ['p-1'] },
    ]);
    setup({ view: 'projects', projectsOpen: false });
    expect(screen.queryByText('Odoo Rollout')).not.toBeInTheDocument();
  });
});

describe('what clicking does', () => {
  it('navigates to Projects, and to Agents at its one address', () => {
    const { view } = setup();
    fireEvent.click(screen.getByText('Projects'));
    expect(view()).toBe('projects');
    fireEvent.click(screen.getByText('Agents'));
    expect(view()).toBe('agents');
    expect(window.location.hash).toBe('#/agents');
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

  it('navigating into Chat from elsewhere lands on chat', () => {
    const { view } = setup({ view: 'settings' });
    fireEvent.click(screen.getByText('Chat'));
    expect(view()).toBe('chat');
    expect(window.location.hash).toBe('#/chat');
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
    window.location.hash = '#/agents/tools'
    setup({ view: 'agents' });
    expect(screen.getByRole('button', { name: 'Agents' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: 'Settings' })).not.toHaveAttribute('aria-current');
  });

  it('has Home where Infrastructure, and before it Clusters, Applications, Services, Monitoring and Running, were', () => {
    const { view } = setup();
    for (const gone of ['Infrastructure', 'Clusters', 'Applications', 'Services', 'Monitoring', 'Running']) expect(screen.queryByText(gone), gone).toBeNull();
    fireEvent.click(screen.getByText('Home'));
    expect(view()).toBe('home');
    expect(window.location.hash).toBe('#/home');
  });

  it('marks the active page too', () => {
    setup({ view: 'settings' });
    expect(screen.getByText('Settings').closest('button')?.className).toMatch(/bg-\[var\(--leaf-stem\)\]/);
    expect(screen.getByText('Machines').closest('button')?.className).not.toMatch(/bg-\[var\(--leaf-stem\)\]/);
  });
});

describe('the tree list under Projects', () => {
  it('lists each project once, never a plan that has no project, and opens one at its address on click', async () => {
    vi.mocked(groveApi.listTrees).mockResolvedValue([
      { id: 't-1', name: 'Odoo Rollout', type: 'default', branchCount: 3, updatedAt: '2026-08-26T00:00:00Z', projectIds: ['p-1'] },
      { id: 't-2', name: 'Odoo Returns', type: 'default', branchCount: 1, updatedAt: '2026-08-26T00:00:00Z', projectIds: ['p-1'] },
      { id: 't-3', name: 'Paper', type: 'research', branchCount: 1, updatedAt: '2026-08-26T00:00:00Z' },
    ]);

    setup({ view: 'projects' });

    await screen.findByText('Odoo Rollout');
    expect(screen.queryByText('Odoo Returns')).toBeNull();
    expect(screen.queryByText('Paper')).toBeNull();
    fireEvent.click(screen.getByText('Odoo Rollout'));

    expect(window.location.hash).toBe('#/projects/p-1');
  });

  const onTreeTwosBoard = async (): Promise<void> => {
    vi.mocked(groveApi.listTrees).mockResolvedValue([
      { id: 't-1', name: 'Tree One', type: 'default', branchCount: 1, updatedAt: '2026-08-26T00:00:00Z', projectIds: ['t-1'] },
      { id: 't-2', name: 'Tree Two', type: 'default', branchCount: 1, updatedAt: '2026-08-26T00:00:00Z', projectIds: ['t-2'] },
    ]);
    window.location.hash = '#/projects/t-2/board';
    setup({ view: 'projects' });
    await screen.findByText('Tree Two');
    expect(screen.getByText('Tree Two').closest('button')!.className).toMatch(/bg-\[var\(--bark-600\)\]/);
  };

  it('marks the tree matching the URL hash as active', async () => {
    await onTreeTwosBoard();
    expect(screen.getByText('Tree One').closest('button')!.className).not.toMatch(/bg-\[var\(--bark-600\)\]/);
  });

  it('updates the active tree when another tree is clicked while already on projects', async () => {
    await onTreeTwosBoard();

    fireEvent.click(screen.getByText('Tree One'));

    expect(window.location.hash).toBe('#/projects/t-1');
    expect(screen.getByText('Tree One').closest('button')!.className).toMatch(/bg-\[var\(--bark-600\)\]/);
    expect(screen.getByText('Tree Two').closest('button')!.className).not.toMatch(/bg-\[var\(--bark-600\)\]/);
  });

  it('stays out of the way when there are no trees', () => {
    setup({ view: 'projects' });
    expect(screen.queryByText(/branch/i)).not.toBeInTheDocument();
  });
});
