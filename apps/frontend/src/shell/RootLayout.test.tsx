import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { io } from 'socket.io-client';
import App from '../App';
import { api } from '../api/client';
import { disconnectShared, useShellStore, useTypedText } from '../features/platform';
import * as clustersApi from '../features/infrastructure/api/clusters';
import * as infrastructureApi from '../features/infrastructure/api/infrastructure';
import * as monitoringApi from '../features/monitoring/api/monitoring';
import * as machinesApi from '../features/machines/api';
import * as deploymentsApi from '../features/apps/api/deployments';
import * as credentialsApi from '../features/infrastructure/api/credentials';
import * as authApi from '../features/platform/api';
import * as identityApi from '../features/instances/api/identity';
import * as talkApi from '../features/projects/api/talk';
import * as accountsApi from '../features/accounts/api';
import { forgetJoin, pendingJoin, rememberJoin } from '../features/accounts/lib/pending-join';
import * as instancesApi from '../features/instances/api/instances';
import { KOALA_INSTALL_CHANGED } from '@koala/engine-core/koala-install';
import { SESSION_CHANGED } from '@koala/engine-core/socket-again';
import { ROOT_HEALTH_PAGE } from '@koala/engine-core/web-pages';
import { INSTANCE_GO_URL } from '../features/instances';
import { replacedLocation } from '../test/location';
import { createMemoryHistory } from '@tanstack/react-router';
import { createProvisioningRouter, router } from './router';
import { signedInShell } from '../test/signed-in';
import { DESKTOP_WIDTH, PHONE_WIDTH, pageIsWide } from '../test/width';

vi.mock('../features/infrastructure/api/clusters', async (importOriginal) => (await import('../test/mocked-module')).withMocked(importOriginal<typeof clustersApi>, 'listClusters'));
vi.mock('../features/infrastructure/api/infrastructure', async (importOriginal) => (await import('../test/mocked-module')).withMocked(importOriginal<typeof infrastructureApi>, 'getInfrastructure', 'getClusterContents'));
vi.mock('../features/monitoring/api/monitoring', async (importOriginal) => (await import('../test/mocked-module')).withMocked(importOriginal<typeof monitoringApi>, 'getClusterHealth'));
vi.mock('../features/machines/api', async (importOriginal) => (await import('../test/mocked-module')).withResolved(importOriginal<typeof machinesApi>, { listLocalAgentDevices: [] }));
vi.mock('../features/apps/api/deployments',async (importOriginal) => (await import('../test/mocked-module')).withMocked(importOriginal<typeof deploymentsApi>, 'listDeployments', 'destroyResource'));
vi.mock('../features/infrastructure/api/credentials', async (importOriginal) => (await import('../test/mocked-module')).withMocked(importOriginal<typeof credentialsApi>, 'listProviders'));
vi.mock('../features/platform/api', async (importOriginal) => (await import('../test/mocked-module')).withMocked(importOriginal<typeof authApi>, 'getMe', 'logout', 'projectsOnPlace', 'signInPlace'));
vi.mock('../features/projects/api/talk', async (importOriginal) => (await import('../test/mocked-module')).withResolved(importOriginal<typeof talkApi>, { getTalk: { projects: [] } }));
vi.mock('../features/accounts/api', async (importOriginal) => (await import('../test/mocked-module')).withMocked(importOriginal<typeof accountsApi>, 'getInvitation', 'getMyRemovalProgress', 'getRemovalPreview', 'getSecurityEvents', 'removeMyAccount', 'joinProject', 'listProjectsOn', 'listSessions'));
vi.mock('../features/instances/api/identity',async (importOriginal) => (await import('../test/mocked-module')).withMocked(importOriginal<typeof identityApi>, 'getMyInstance'));
vi.mock('../features/instances/api/instances', async (importOriginal) => ({
  ...(await importOriginal<typeof instancesApi>()),
  useMySetup: vi.fn(() => ({ data: null, isPending: false })),
}));

beforeEach(() => {
  vi.mocked(accountsApi.listProjectsOn).mockResolvedValue({ projects: [], apps: [] });
});

const show = (at?: string) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const opened = at === undefined ? router : createProvisioningRouter(createMemoryHistory({ initialEntries: [at] }));
  return render(<QueryClientProvider client={client}><App router={opened} /></QueryClientProvider>);
};

const captureSocket = () => {
  const listeners = new Map<string, Array<(data?: unknown) => void>>();
  const socket = {
    connected: true,
    connect: vi.fn(),
    on: vi.fn((event: string, listener: (data?: unknown) => void) => {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
    }),
    off: vi.fn(),
    emit: vi.fn(),
    disconnect: vi.fn(),
    io: { on: vi.fn(), off: vi.fn() },
  };
  disconnectShared();
  vi.mocked(io).mockReturnValueOnce(socket as never);
  return (event: string, payload?: unknown) => {
    for (const listener of listeners.get(event) ?? []) listener(payload);
  };
};

describe('the frame at the width of a phone', () => {
  beforeEach(() => {
    signedInShell();
    vi.mocked(identityApi.getMyInstance).mockResolvedValue({ instance: null, servesTenants: true });
    useShellStore.getState().closeMore();
    window.history.replaceState({}, '', '/');
  });

  const barPlaces = async () => within(await screen.findByRole('navigation', { name: 'Main' })).getAllByRole('button').map((button) => button.textContent);

  it('has a bar across the bottom with More, a slim bar naming Koala at the top, and no sidebar', async () => {
    pageIsWide(PHONE_WIDTH);
    show();
    expect(await barPlaces()).toEqual(['Home', 'Projects', 'Chat', 'Apps', 'More']);
    expect(screen.getByRole('heading', { level: 1, name: 'Koala' })).toBeInTheDocument();
    for (const inSidebar of ['Machines', 'Agents', 'Sign out']) expect(screen.queryByRole('button', { name: inSidebar }), inSidebar).toBeNull();
    expect(screen.queryByRole('region', { name: 'More' })).toBeNull();
  });

  it('opens More over the page, goes to the place chosen there and closes it', async () => {
    pageIsWide(PHONE_WIDTH);
    show();
    await barPlaces();
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.click(within(screen.getByRole('region', { name: 'More' })).getByRole('button', { name: 'Open Settings' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/settings'));
    expect(screen.queryByRole('region', { name: 'More' })).toBeNull();
    expect(screen.getByRole('button', { name: 'More' })).toHaveAttribute('aria-current', 'page');
    act(() => { router.history.push('/'); });
  });

  it('offers someone who only works on projects a bar with Projects and More', async () => {
    vi.mocked(authApi.getMe).mockResolvedValue({ id: 'cy', email: 'cy@example.com', permissions: { use: false }, projects: [{ id: 'p1' }] });
    pageIsWide(PHONE_WIDTH);
    show();
    expect(await barPlaces()).toEqual(['Projects', 'More']);
    act(() => { router.history.push('/'); });
  });

  it('has its sidebar, and neither the bar nor More, on a desktop', async () => {
    show();
    expect(await screen.findByRole('button', { name: 'Machines' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'More' })).toBeNull();
    expect(screen.getAllByRole('heading', { level: 1, name: 'Koala' })).toHaveLength(1);
  });

  it('changes from one to the other as the window is made narrower and wider, and a wider page never opens on More', async () => {
    show();
    expect(await screen.findByRole('button', { name: 'Machines' })).toBeInTheDocument();
    act(() => pageIsWide(PHONE_WIDTH));
    expect(screen.queryByRole('button', { name: 'Machines' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.getByRole('region', { name: 'More' })).toBeInTheDocument();
    act(() => pageIsWide(DESKTOP_WIDTH));
    expect(screen.queryByRole('region', { name: 'More' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Machines' })).toBeInTheDocument();
    act(() => pageIsWide(PHONE_WIDTH));
    expect(screen.queryByRole('region', { name: 'More' })).toBeNull();
  });
});

describe('where a signed-in person lands', () => {
  beforeEach(signedInShell);

  it('root\'s page never reads clusters, deployments or cloud providers', async () => {
    vi.mocked(identityApi.getMyInstance).mockResolvedValue({ instance: null, servesTenants: false });
    show();
    expect((await screen.findAllByRole('button', { name: /Sign out/ })).length).toBeGreaterThan(0);
    expect(screen.queryByRole('navigation', { name: 'Main' })).toBeNull();
    expect(clustersApi.listClusters).not.toHaveBeenCalled();
    expect(deploymentsApi.listDeployments).not.toHaveBeenCalled();
    expect(credentialsApi.listProviders).not.toHaveBeenCalled();
  });

  it('fetches what it shows again when its connection comes back, since it heard nothing while away', async () => {
    const connected: Array<() => void> = [];
    const socket = { connected: false, connect: vi.fn(), on: vi.fn((event: string, listener: () => void) => { if (event === 'connect') connected.push(listener); }), off: vi.fn(), emit: vi.fn(), disconnect: vi.fn(), io: { on: vi.fn(), off: vi.fn() } };
    disconnectShared();
    vi.mocked(io).mockReturnValueOnce(socket as never);
    vi.mocked(identityApi.getMyInstance).mockResolvedValue({ instance: null, servesTenants: false });
    show();
    expect((await screen.findAllByRole('button', { name: /Sign out/ })).length).toBeGreaterThan(0);
    for (const listener of connected) listener();
    await waitFor(() => expect(socket.connect).toHaveBeenCalled());
    const asked = vi.mocked(identityApi.getMyInstance).mock.calls.length;
    for (const listener of connected) listener();
    await waitFor(() => expect(vi.mocked(identityApi.getMyInstance).mock.calls.length).toBeGreaterThan(asked));
  });

  it('a missing identity route is an error shown, not "no instance", and reads nothing of a tenant', async () => {
    vi.mocked(identityApi.getMyInstance).mockRejectedValue(Object.assign(new Error('Request failed with status code 404'), { response: { status: 404, data: { error: 'Cannot GET /api/identity/instance' } } }));
    show();
    expect(await screen.findByText(/Koala could not tell whether this server holds your work/)).toBeInTheDocument();
    expect(screen.getByText(/Cannot GET \/api\/identity\/instance/)).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Main' })).toBeNull();
    expect(clustersApi.listClusters).not.toHaveBeenCalled();
  });
});

describe('an owner held back from their Koala', () => {
  const stood = replacedLocation();
  const { assign } = stood;

  beforeEach(() => {
    signedInShell();
    stood.install();
  });

  afterEach(() => {
    stood.restore();
    vi.mocked(instancesApi.useMySetup).mockRestore();
  });

  it('shows someone with no Koala everything shared with them first, with adding a machine below', async () => {
    vi.mocked(accountsApi.listProjectsOn).mockResolvedValue({
      projects: [{ instanceId: 'inst-ann', projectId: 'p1', name: 'Shop', ownerEmail: 'ann@example.com', open: true }],
      apps: [{ instanceId: 'inst-ann', app: 'odoo-1', name: 'Shop Odoo', address: 'https://shop.ann.example', ownerEmail: 'ann@example.com', open: true }],
    });
    vi.mocked(identityApi.getMyInstance).mockResolvedValue({ instance: null, servesTenants: false });
    show();
    const open = await screen.findByRole('link', { name: 'Open Shop' });
    expect(screen.getByRole('link', { name: 'Open Shop Odoo' })).toBeInTheDocument();
    expect(open.compareDocumentPosition(await screen.findByTestId('add-a-machine')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(assign).not.toHaveBeenCalled();
  });

  it('sends someone with no Koala straight to the one thing shared with them', async () => {
    vi.mocked(accountsApi.listProjectsOn).mockResolvedValue({ projects: [{ instanceId: 'inst-ann', projectId: 'p1', name: 'Shop', ownerEmail: 'ann@example.com', open: true }], apps: [] });
    vi.mocked(identityApi.getMyInstance).mockResolvedValue({ instance: null, servesTenants: false });
    show();
    await waitFor(() => expect(assign).toHaveBeenCalledWith(`${INSTANCE_GO_URL}?project=p1`));
  });

  it('tells someone a Koala sent back, with no Koala of their own, that it did not let them in, and keeps adding a machine below', async () => {
    vi.mocked(identityApi.getMyInstance).mockResolvedValue({ instance: null, servesTenants: false });
    show();
    act(() => { router.history.push('/projects-on?refused=1'); });
    expect(await screen.findByText('That Koala did not let you in: you are not on any of its projects.')).toHaveAttribute('role', 'status');
    expect(await screen.findByTestId('add-a-machine')).toBeInTheDocument();
    act(() => { router.history.push('/'); });
  });

  it('keeps someone with a Koala of their own at root to see the projects they are on, and sends them on from anywhere else', async () => {
    vi.mocked(accountsApi.listProjectsOn).mockResolvedValue({ projects: [{ instanceId: 'inst-ann', projectId: 'p1', name: 'Shop', ownerEmail: 'ann@example.com', open: true }], apps: [] });
    vi.mocked(identityApi.getMyInstance).mockResolvedValue({ instance: { id: 'inst-1', url: 'https://luno.people.example' }, servesTenants: false });
    show();
    act(() => { router.history.push('/projects-on'); });
    expect(await screen.findByRole('link', { name: 'Open Shop' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Your own Koala' }).getAttribute('href')).toBe(INSTANCE_GO_URL);
    expect(screen.getAllByRole('heading', { name: 'Shared with you' }).map((heading) => heading.tagName)).toEqual(['H1']);
    expect(screen.getByText('What people have invited you to.')).toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();
    act(() => { router.history.push('/'); });
  });

  it('keeps someone with a Koala of their own at root on the page of their account, where its password, two-factor and security history are, and says there what they changed', async () => {
    vi.mocked(authApi.getMe).mockResolvedValue({ id: 'u1', email: 'u@example.com', permissions: { 'manage-own-account': true } });
    vi.mocked(accountsApi.listSessions).mockResolvedValue([]);
    vi.mocked(accountsApi.getSecurityEvents).mockResolvedValue({ events: [{ id: 'e1', kind: 'password-changed', at: '2026-12-29T14:03:00.000Z', said: 'Your Koala password was changed.' }] });
    vi.mocked(identityApi.getMyInstance).mockResolvedValue({ instance: { id: 'inst-1', url: 'https://luno.people.example' }, servesTenants: false });
    show('/account');
    expect(await screen.findByRole('heading', { name: 'Your Koala account' })).toBeInTheDocument();
    expect(await screen.findByText('Your Koala password was changed.')).toBeInTheDocument();
    for (const part of ['Password', 'Two-factor sign-in', 'Signed-in sessions', 'Signed in elsewhere']) expect(screen.getByRole('heading', { name: part }), part).toBeInTheDocument();
    act(() => { useShellStore.getState().pushNotification({ type: 'info', message: 'Your password is changed.' }); });
    expect(await screen.findByText('Your password is changed.')).toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();
  });

  it('links someone with no Koala of their own to the page of their account', async () => {
    vi.mocked(identityApi.getMyInstance).mockResolvedValue({ instance: null, servesTenants: false });
    show();
    expect((await screen.findByRole('link', { name: 'Account and security' })).getAttribute('href')).toBe('#/account');
  });

  it('takes someone back to a kept invite once they are signed in, and joins them there', async () => {
    vi.mocked(accountsApi.getInvitation).mockResolvedValue({ projectName: 'Shop', inviterEmail: 'ann@example.com', email: 'u@example.com', state: 'open' });
    vi.mocked(accountsApi.joinProject).mockResolvedValue({ instanceId: 'inst-ann', projectId: 'p1', projectName: 'Shop' });
    vi.mocked(identityApi.getMyInstance).mockResolvedValue({ instance: null, servesTenants: false });
    rememberJoin({ code: 'abc', email: 'u@example.com' });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Join' }));
    expect(await screen.findByRole('link', { name: 'Open Shop' })).toBeInTheDocument();
    expect(pendingJoin()).toBeUndefined();
  });

  const since = '2026-10-29T10:00:00.000Z';
  const notYet = 'root has not reached your Koala at https://luno.people.example yet; it sends you on once your Koala answers there';
  it.each([
    { held: 'their Koala is not answering', instance: { unreachableSince: since }, says: 'Your instance is not answering' },
    { held: 'root is not ready to send them on', instance: { signInWaiting: notYet }, says: `Root can't send you on: ${notYet}.` },
  ])('says $held, and sends them on as soon as root says their Koala changed and answers', async ({ instance, says }) => {
    const emit = captureSocket();
    vi.mocked(instancesApi.useMySetup).mockReturnValue({ data: { watch: { notifyWhenUnreachable: true, reach: { reachable: false, unreachableSince: since } } }, isPending: false } as never);
    vi.mocked(identityApi.getMyInstance).mockResolvedValue({ instance: { id: 'inst-1', url: 'https://luno.people.example', ...instance }, servesTenants: false });
    show();
    expect(await screen.findByText(says)).toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();
    vi.mocked(identityApi.getMyInstance).mockResolvedValue({ instance: { id: 'inst-1', url: 'https://luno.people.example' }, servesTenants: false });
    emit(KOALA_INSTALL_CHANGED);
    await waitFor(() => expect(assign).toHaveBeenCalledWith(INSTANCE_GO_URL));
  });
});

describe('where a signed-out person goes', () => {
  const START = '/api/auth/oidc/start';
  const stood = replacedLocation();
  const { assign } = stood;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(authApi.getMe).mockResolvedValue(null);
    useShellStore.getState().setUser(null);
    useShellStore.getState().setAuthLoading(true);
    vi.mocked(authApi.signInPlace).mockResolvedValue({ url: START, providers: [] });
    stood.install();
  });

  afterEach(() => {
    stood.restore();
  });

  it('says what it is waiting for while the server has not answered who is signed in, instead of a page without a word', async () => {
    vi.mocked(authApi.getMe).mockReturnValue(new Promise(() => undefined));
    show();
    expect(await screen.findByRole('status')).toHaveTextContent('Finding out who is signed in…');
  });

  it('says at once why it cannot tell who is signed in when the server failed, asks no more by itself, and asks again when the person says so', async () => {
    vi.mocked(authApi.getMe).mockRejectedValue(Object.assign(new Error('Request failed with status code 500'), { response: { status: 500, data: { error: 'the session store did not answer', errorId: 'e-7' } } }));
    show();
    expect(await screen.findByText('Koala could not tell who is signed in: the session store did not answer (error id e-7)')).toBeInTheDocument();
    expect(authApi.getMe).toHaveBeenCalledOnce();
    vi.mocked(authApi.getMe).mockResolvedValue(null);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith(START));
    expect(authApi.getMe).toHaveBeenCalledTimes(2);
  });

  it('goes to the sign-in place when no sign-in is waiting for it', async () => {
    window.history.replaceState({}, '', '/');
    show();
    await waitFor(() => expect(assign).toHaveBeenCalledWith(START));
    expect(screen.queryByRole('button', { name: /^sign in$/i })).toBeNull();
  });

  it('comes back after signing in to the page of root that a security email or a Koala linked to', async () => {
    show('/account');
    await waitFor(() => expect(assign).toHaveBeenCalledWith(`${START}?next=${encodeURIComponent('/#/account')}`));
  });

  it('shows the sign-in form for the sign-in root is resuming, and goes nowhere by itself', async () => {
    window.history.replaceState({}, '', `/?resume=${encodeURIComponent('/oidc/interaction/u1')}`);
    show();
    expect(await screen.findByRole('button', { name: /^sign in$/i })).toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();
  });

  it('never shows the form for a resume that is not root\'s sign-in, and goes to the sign-in place instead', async () => {
    window.history.replaceState({}, '', `/?resume=${encodeURIComponent('https://elsewhere.example/oidc/interaction/u1')}`);
    show();
    await waitFor(() => expect(assign).toHaveBeenCalledWith(START));
    expect(screen.queryByRole('button', { name: /^sign in$/i })).toBeNull();
  });

  it('shows an emailed invite to someone signed out, goes nowhere by itself, and keeps the invite for the sign-up root resumes', async () => {
    vi.mocked(accountsApi.getInvitation).mockResolvedValue({ projectName: 'Shop', inviterEmail: 'ann@example.com', email: 'bo@example.com', state: 'open' });
    const page = show();
    act(() => { router.history.push('/join?code=abc'); });
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in or make your account' }));
    expect(assign).toHaveBeenCalledWith(START);
    expect(assign).toHaveBeenCalledTimes(1);
    expect(pendingJoin()).toEqual({ code: 'abc', email: 'bo@example.com' });
    act(() => { router.history.push('/'); });
    page.unmount();
    forgetJoin();
  });

  it('fills the sign-up root resumes with the invite kept for it', async () => {
    rememberJoin({ code: 'abc', email: 'bo@example.com' });
    window.history.replaceState({}, '', `/?resume=${encodeURIComponent('/oidc/interaction/u1')}`);
    show();
    expect(await screen.findByDisplayValue('abc')).toBeInTheDocument();
    expect(screen.getByDisplayValue('bo@example.com')).toBeInTheDocument();
    forgetJoin();
  });

  it('says where sign-in could not be found rather than showing a form with nowhere to go', async () => {
    vi.mocked(authApi.signInPlace).mockRejectedValue(new Error('Request failed with status code 502'));
    window.history.replaceState({}, '', `/?resume=${encodeURIComponent('/oidc/interaction/u1')}`);
    show();
    expect(await screen.findByRole('alert')).toHaveTextContent('Koala could not find where to sign in: Request failed with status code 502');
    expect(screen.queryByRole('button', { name: /^sign in$/i })).toBeNull();
    vi.mocked(authApi.signInPlace).mockResolvedValue({ url: START, providers: [] });
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: /^sign in$/i })).toBeInTheDocument();
  });
});

describe('signing out of a Koala', () => {
  const END = 'http://root.example/oidc/session/end?id_token_hint=t';
  const stood = replacedLocation();
  const { assign } = stood;

  beforeEach(() => {
    signedInShell();
    vi.mocked(identityApi.getMyInstance).mockResolvedValue({ instance: null, servesTenants: true });
    vi.mocked(authApi.signInPlace).mockResolvedValue({ url: '/api/auth/oidc/start', providers: [] });
    vi.mocked(authApi.logout).mockResolvedValue(END);
    useShellStore.getState().setUser(null);
    useShellStore.getState().setAuthLoading(true);
    window.history.replaceState({}, '', '/');
    stood.install();
  });

  afterEach(() => {
    stood.restore();
  });

  const refusedConnection = () => {
    const refusals: Array<(err: unknown) => void> = [];
    const socket = { connected: false, connect: vi.fn(), on: vi.fn((event: string, listener: (err: unknown) => void) => { if (event === 'connect_error') refusals.push(listener); }), off: vi.fn(), emit: vi.fn(), disconnect: vi.fn(), io: { on: vi.fn(), off: vi.fn() } };
    disconnectShared();
    vi.mocked(io).mockReturnValueOnce(socket as never);
    return () => { for (const listener of refusals) listener(new Error('Unauthorized')); };
  };

  it('goes only to root to end the sign-in there, closing its live connection, and never starts a new sign-in on the way', async () => {
    const socket = { connected: true, connect: vi.fn(), on: vi.fn(), off: vi.fn(), emit: vi.fn(), disconnect: vi.fn(), io: { on: vi.fn(), off: vi.fn() } };
    disconnectShared();
    vi.mocked(io).mockReturnValue(socket as never);
    show();
    (await screen.findByRole('button', { name: 'Sign out' })).click();
    expect(await screen.findByText('Signing you out of Koala…')).toBeInTheDocument();
    expect(assign.mock.calls).toEqual([[END]]);
    expect(socket.disconnect).toHaveBeenCalled();
    expect(authApi.signInPlace).not.toHaveBeenCalled();
  });

  it('asks first when something typed is not saved, stays when they choose to, and signs out when they choose to leave it', async () => {
    const typed = renderHook(() => useTypedText('the message you have not sent'));
    show();
    const signOut = await screen.findByRole('button', { name: 'Sign out' });
    fireEvent.click(signOut);
    expect(screen.getByRole('alertdialog')).toHaveTextContent('the message you have not sent');
    fireEvent.click(screen.getByRole('button', { name: 'Stay and keep editing' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(authApi.logout).not.toHaveBeenCalled();
    fireEvent.click(signOut);
    fireEvent.click(screen.getByRole('button', { name: 'Leave without saving' }));
    await waitFor(() => expect(assign.mock.calls).toEqual([[END]]));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    typed.unmount();
  });

  it('says it is signing out as soon as it is asked, and asks the server nothing more while the session ends', async () => {
    let end = (_at: string): void => undefined;
    vi.mocked(authApi.logout).mockReturnValue(new Promise((resolve) => { end = resolve; }));
    const reached: string[] = [];
    const over = <T,>(url: string, data: T) => () => api.get<T>(url, { adapter: async (config) => { reached.push(url); return { data, status: 200, statusText: 'OK', headers: {}, config }; } }).then((answer) => answer.data);
    vi.mocked(clustersApi.listClusters).mockImplementation(over('/clusters', []));
    vi.mocked(deploymentsApi.listDeployments).mockImplementation(over('/deployments', []));
    vi.mocked(talkApi.getTalk).mockImplementation(over('/talk', { projects: [] }));
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      show();
      const signOut = await screen.findByRole('button', { name: 'Sign out' });
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(new Set(reached)).toEqual(new Set(['/clusters', '/deployments', '/talk']));
      fireEvent.click(signOut);
      expect(await screen.findByText('Signing you out of Koala…')).toBeInTheDocument();
      reached.splice(0);
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(reached).toEqual([]);
    } finally {
      vi.useRealTimers();
      vi.mocked(talkApi.getTalk).mockResolvedValue({ projects: [] });
    }
    end(END);
    await waitFor(() => expect(assign.mock.calls).toEqual([[END]]));
    expect(reached).toEqual([]);
  });

  it.each([
    ['a page of the Koala', '/', async () => { vi.mocked(identityApi.getMyInstance).mockResolvedValue({ instance: null, servesTenants: true }); }],
    ['the page of someone with no Koala yet', '/', async () => { vi.mocked(identityApi.getMyInstance).mockResolvedValue({ instance: null, servesTenants: false }); }],
    ['root\'s admin page', '/admin', async () => {
      vi.mocked(identityApi.getMyInstance).mockResolvedValue({ instance: null, servesTenants: false });
      vi.mocked(authApi.getMe).mockResolvedValue({ id: 'u1', email: 'u@example.com', permissions: { use: true, administer: true, 'manage-accounts': true } });
    }],
    ['what is shared with someone', '/projects-on', async () => { vi.mocked(identityApi.getMyInstance).mockResolvedValue({ instance: { id: 'inst-1', url: 'https://luno.people.example' }, servesTenants: false }); }],
    ['an invite for another address', '/join?code=abc', async () => {
      vi.mocked(identityApi.getMyInstance).mockResolvedValue({ instance: null, servesTenants: false });
      vi.mocked(accountsApi.getInvitation).mockResolvedValue({ projectName: 'Shop', inviterEmail: 'ann@example.com', email: 'bo@example.com', state: 'open' });
    }],
    ['a page that could not tell whose server this is', '/', async () => { vi.mocked(identityApi.getMyInstance).mockRejectedValue(new Error('Request failed with status code 502')); }],
  ])('keeps %s and says there why the session could not be ended', async (_page, at, given) => {
    await given();
    vi.mocked(authApi.logout).mockRejectedValue(new Error('Network Error'));
    useShellStore.setState({ notifications: [] });
    show(at);
    const signOut = await screen.findByRole('button', { name: 'Sign out' });
    fireEvent.click(signOut);
    expect(await screen.findByText('Could not sign you out: Network Error')).toBeInTheDocument();
    expect(screen.queryByText('Signing you out of Koala…')).toBeNull();
    expect(signOut).toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();
    useShellStore.setState({ notifications: [] });
  });

  it.each([
    ['a collaborator', false, '/projects'],
    ['the owner', true, '/home'],
  ] as const)('sends %s to sign in when root has no sign-in to end, and leaves them at the front page, so coming back refuses them nothing', async (_who, use, home) => {
    vi.mocked(authApi.getMe).mockResolvedValue({ id: 'cy', email: 'cy@example.com', permissions: { use } });
    vi.mocked(authApi.logout).mockResolvedValue(undefined);
    useShellStore.setState({ notifications: [] });
    const page = show();
    act(() => { router.history.push('/projects'); });
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/api/auth/oidc/start'));
    expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
    page.unmount();
    show();
    expect(await screen.findByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    await waitFor(() => expect(router.state.location.pathname).toBe(home));
    expect(useShellStore.getState().notifications).toEqual([]);
    act(() => { router.history.push('/'); });
  });

  it('signs out from the page of what is shared with someone at root', async () => {
    vi.mocked(identityApi.getMyInstance).mockResolvedValue({ instance: { id: 'inst-1', url: 'https://luno.people.example' }, servesTenants: false });
    show('/projects-on');
    expect(await screen.findByRole('heading', { name: 'Shared with you' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(assign.mock.calls).toEqual([[END]]));
  });

  it('signs out, or asks again, when Koala cannot tell whether this server holds their work', async () => {
    vi.mocked(identityApi.getMyInstance).mockRejectedValue(new Error('Request failed with status code 502'));
    show();
    expect(await screen.findByRole('alert')).toHaveTextContent('Koala could not tell whether this server holds your work: Request failed with status code 502');
    const asked = vi.mocked(identityApi.getMyInstance).mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(vi.mocked(identityApi.getMyInstance).mock.calls.length).toBeGreaterThan(asked));
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(assign.mock.calls).toEqual([[END]]));
  });

  it('signs out from More on a phone, where there is no sidebar to hold Sign out', async () => {
    pageIsWide(PHONE_WIDTH);
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'More' }));
    fireEvent.click(within(screen.getByRole('region', { name: 'More' })).getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByText('Signing you out of Koala…')).toBeInTheDocument();
    expect(assign.mock.calls).toEqual([[END]]);
  });

  it('signs out at root someone who opened an invite for another address and chose to sign out', async () => {
    vi.mocked(identityApi.getMyInstance).mockResolvedValue({ instance: null, servesTenants: false });
    vi.mocked(accountsApi.getInvitation).mockResolvedValue({ projectName: 'Shop', inviterEmail: 'ann@example.com', email: 'bo@example.com', state: 'open' });
    show();
    act(() => { router.history.push('/join?code=abc'); });
    expect(await screen.findByText('This invite is for bo@example.com, and you are signed in as u@example.com.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByText('Signing you out of Koala…')).toBeInTheDocument();
    expect(assign.mock.calls).toEqual([[END]]);
    act(() => { router.history.push('/'); });
  });

  it('asks a signed-in person to sign in again when root wants a fresh sign-in, and goes nowhere by itself', async () => {
    window.history.replaceState({}, '', `/?resume=${encodeURIComponent('/oidc/interaction/u1')}&again=1`);
    show();
    expect(await screen.findByRole('button', { name: /^sign in$/i })).toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();
  });

  it('goes back into root\'s sign-in at once for a signed-in person when root does not ask again', async () => {
    window.history.replaceState({}, '', `/?resume=${encodeURIComponent('/oidc/interaction/u1')}`);
    show();
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/oidc/interaction/u1'));
    expect(screen.queryByRole('button', { name: /^sign in$/i })).toBeNull();
  });

  it('goes to sign in when the person was signed out elsewhere', async () => {
    const refuse = refusedConnection();
    show();
    expect(await screen.findByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    vi.mocked(authApi.getMe).mockResolvedValue(null);
    refuse();
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/api/auth/oidc/start'));
    expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
  });

  it('keeps the page when the person is still signed in', async () => {
    const refuse = refusedConnection();
    show();
    expect(await screen.findByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    const asked = vi.mocked(authApi.getMe).mock.calls.length;
    refuse();
    await waitFor(() => expect(vi.mocked(authApi.getMe).mock.calls.length).toBeGreaterThan(asked));
    await vi.mocked(authApi.getMe).mock.results.at(-1)?.value;
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();
  });

  it('is told why when Koala could not say who is signed in after the sign-in changed in another tab, and has its page back once it can', async () => {
    const emit = captureSocket();
    show();
    expect(await screen.findByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    vi.mocked(authApi.getMe).mockRejectedValueOnce(Object.assign(new Error('Request failed with status code 500'), { response: { status: 500, data: { error: 'the session store did not answer' } } }));
    act(() => { emit(SESSION_CHANGED); });
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Koala could not tell who is signed in: the session store did not answer'));
    expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
    act(() => { emit(SESSION_CHANGED); });
    expect(await screen.findByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    expect(screen.queryByText(/could not tell who is signed in/)).toBeNull();
    expect(assign).not.toHaveBeenCalled();
  });

  it('goes to sign in once the sign-in ended in another tab', async () => {
    const emit = captureSocket();
    show();
    expect(await screen.findByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    vi.mocked(authApi.getMe).mockResolvedValue(null);
    act(() => { emit(SESSION_CHANGED); });
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/api/auth/oidc/start'));
    expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
  });
});

describe('someone who has only an app of the owner\'s', () => {
  const stood = replacedLocation();
  const { assign } = stood;
  const AT_ROOT = 'https://app.example.com/#/projects-on';

  beforeEach(() => {
    signedInShell();
    vi.mocked(authApi.getMe).mockResolvedValue({ id: 'cy', email: 'cy@example.com', permissions: { use: false }, projects: [] });
    vi.mocked(identityApi.getMyInstance).mockResolvedValue({ instance: null, servesTenants: true });
    vi.mocked(authApi.projectsOnPlace).mockResolvedValue(AT_ROOT);
    assign.mockClear();
    stood.install();
  });
  afterEach(stood.restore);

  it('is sent from the owner\'s Koala to what is shared with them at root, and shown no Koala of no projects on the way', async () => {
    show();
    await waitFor(() => expect(assign).toHaveBeenCalledWith(AT_ROOT));
    expect(screen.getByRole('status').textContent).toBe('Opening what is shared with you…');
    expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
  });

  it('is told when Koala could not read where to send them, and is sent there once it can', async () => {
    vi.mocked(authApi.projectsOnPlace).mockRejectedValueOnce(new Error('Network Error'));
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith(AT_ROOT));
  });

  it('leaves someone on a project in the Koala', async () => {
    vi.mocked(authApi.getMe).mockResolvedValue({ id: 'cy', email: 'cy@example.com', permissions: { use: false }, projects: [{ id: 'p1' }] });
    show();
    expect(await screen.findByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();
  });
});

describe('a collaborator on the owner\'s Koala', () => {
  beforeEach(() => {
    signedInShell();
    vi.mocked(authApi.getMe).mockResolvedValue({ id: 'cy', email: 'cy@example.com', permissions: { use: false } });
    vi.mocked(identityApi.getMyInstance).mockResolvedValue({ instance: null, servesTenants: true });
  });

  it('lands on the projects they are on from anywhere else, and reads nothing that is only the owner\'s', async () => {
    show();
    act(() => { router.history.push('/home'); });
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects'));
    expect(await screen.findByText('/home is only for this Koala\'s owner; here are the projects you are on.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Home/ })).toBeNull();
    expect(screen.queryByTestId('home')).toBeNull();
    expect(clustersApi.listClusters).not.toHaveBeenCalled();
    expect(deploymentsApi.listDeployments).not.toHaveBeenCalled();
    expect(credentialsApi.listProviders).not.toHaveBeenCalled();
    act(() => { router.history.push('/projects/t1'); });
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects/t1'));
    act(() => { router.history.push('/'); });
  });

  it('lands in the room they were last in, across their projects', async () => {
    vi.mocked(talkApi.getTalk).mockResolvedValue({ projects: [
      { id: 'p1', name: 'Shop', unread: 0, named: 0, lastRoom: { room: 'general', at: '2026-12-27T10:00:00Z' }, rooms: [] },
      { id: 'p2', name: 'Books', unread: 0, named: 0, lastRoom: { room: 'story-l1', at: '2026-12-28T10:00:00Z' }, rooms: [] },
    ] });
    show();
    act(() => { router.history.push('/'); });
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects/p2/talk/story-l1'));
    vi.mocked(talkApi.getTalk).mockResolvedValue({ projects: [] });
    act(() => { router.history.push('/projects'); });
  });

  it('lands on the projects from the front page without being told anything was refused', async () => {
    useShellStore.setState({ notifications: [] });
    show();
    act(() => { router.history.push('/'); });
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects'));
    expect(useShellStore.getState().notifications).toEqual([]);
  });
});

describe('the owner\'s Koala when it cannot read its clusters, apps or cloud providers', () => {
  beforeEach(() => {
    signedInShell();
    vi.mocked(identityApi.getMyInstance).mockResolvedValue({ instance: null, servesTenants: true });
    vi.mocked(clustersApi.listClusters).mockResolvedValue([]);
    vi.mocked(deploymentsApi.listDeployments).mockResolvedValue([]);
    vi.mocked(credentialsApi.listProviders).mockResolvedValue([]);
  });

  it.each([
    ['clusters', () => vi.mocked(clustersApi.listClusters).mockRejectedValueOnce(new Error('Request failed with status code 500'))],
    ['apps', () => vi.mocked(deploymentsApi.listDeployments).mockRejectedValueOnce(new Error('Request failed with status code 500'))],
    ['cloud providers', () => vi.mocked(credentialsApi.listProviders).mockRejectedValueOnce(new Error('Request failed with status code 500'))],
  ] as const)('says it could not read its %s rather than showing none, and stops once they answer', async (what, fail) => {
    fail();
    show();
    const notice = await waitFor(() => {
      const found = screen.getAllByRole('alert').find((one) => one.textContent?.includes(`Koala could not read its ${what}: Request failed with status code 500`));
      expect(found).toBeDefined();
      return found!;
    });
    fireEvent.click(within(notice).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryAllByRole('alert').filter((one) => one.textContent?.includes(`its ${what}:`))).toHaveLength(0));
  });
});

describe('a notice that says where to look', () => {
  beforeEach(() => {
    signedInShell();
    vi.mocked(identityApi.getMyInstance).mockResolvedValue({ instance: null, servesTenants: true });
    useShellStore.setState({ notifications: [] });
  });

  it('names the page that shows a regression, a proposed prompt change and an alert today', async () => {
    const emit = captureSocket();
    show();
    expect(await screen.findByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    act(() => {
      emit('bench-regression', { runId: 'b1', regressions: ['koala-cluster'] });
      emit('agent-change-ready', { agent: 'koala', better: ['a'], worse: [] });
      emit('monitoring-alert', { change: 'fired', episode: { summary: 'books has not answered for 5 minutes' } });
    });
    expect(await screen.findByText('The bench found 1 regression: koala-cluster passed before and fail now. See Agents, under Checks of the agent each one is for.')).toBeInTheDocument();
    expect(screen.getByText('A proposed prompt change for koala has been compared on the bench (1 better, 0 worse). Review it on Agents → koala → Proposed changes.')).toBeInTheDocument();
    expect(screen.getByText('Alert: books has not answered for 5 minutes. See Home, under Needs you.')).toBeInTheDocument();
  });

  it('goes when the person dismisses it, leaving the others', async () => {
    show();
    expect(await screen.findByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    act(() => {
      useShellStore.getState().pushNotification({ type: 'info', message: 'The first thing.' });
      useShellStore.getState().pushNotification({ type: 'info', message: 'The second thing.' });
    });
    fireEvent.click((await screen.findAllByRole('button', { name: 'Dismiss' }))[0]!);
    expect(screen.queryByText('The first thing.')).toBeNull();
    expect(screen.getByText('The second thing.')).toBeInTheDocument();
  });
});

describe('a cluster\'s logs, opened over the page', () => {
  it('close back to the machine\'s page they were opened from', async () => {
    signedInShell();
    vi.mocked(identityApi.getMyInstance).mockResolvedValue({ instance: null, servesTenants: true });
    vi.mocked(clustersApi.listClusters).mockResolvedValue([{ id: 'c2', name: 'edge', machineId: 'c2', status: 'healthy' }] as never);
    vi.mocked(infrastructureApi.getInfrastructure).mockResolvedValue({ monitoring: { clusters: [{ id: 'c2', name: 'edge', own: false }] } } as never);
    vi.mocked(infrastructureApi.getClusterContents).mockResolvedValue({ clusterId: 'c2', readAt: 'now', reachable: true, can: [], finishedJobs: 0, measured: true, workloads: [], releases: [] } as never);
    vi.mocked(monitoringApi.getClusterHealth).mockResolvedValue({ cluster: { id: 'c2', name: 'edge', state: 'ok', reasons: [], numbers: {}, history: { days: 10, kept: 10, applied: true, can: [] }, apps: 0, own: false }, lines: [], range: '24h', series: [], firing: [], episodes: [], apps: [] } as never);
    vi.mocked(machinesApi.listLocalAgentDevices).mockResolvedValue([{ id: 'c2', name: 'edge', status: 'connected' }] as never);
    show('/machines/c2/details');
    fireEvent.click(await screen.findByRole('button', { name: 'Logs' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Close dashboard' }));
    expect(screen.queryByRole('button', { name: 'Close dashboard' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Logs' })).toBeInTheDocument();
  });
});

describe('a release of an app, while its person is on another page', () => {
  it('is said once when it is ready to preview, and with its reason when it failed', async () => {
    signedInShell();
    vi.mocked(identityApi.getMyInstance).mockResolvedValue({ instance: null, servesTenants: true });
    const emit = captureSocket();
    show();
    await screen.findByRole('navigation', { name: 'Main' });
    const release = { id: 'r1', projectId: 'p1', commit: 'e5d23798aa', state: 'preview' };
    act(() => { emit('odoo-release-updated', release); emit('odoo-release-updated', release); });
    expect(await screen.findAllByText(/A new version \(e5d23798\) is ready to preview/)).toHaveLength(1);
    act(() => { emit('odoo-release-updated', { ...release, id: 'r2', state: 'failed', reason: 'its tests did not pass' }); });
    expect(await screen.findByText('A release of e5d23798 failed: its tests did not pass')).toBeInTheDocument();
  });
});

describe('an account that was removed', () => {
  it('is signed out here once its person has read that it is going', async () => {
    signedInShell();
    vi.mocked(authApi.getMe).mockResolvedValue({ id: 'u1', email: 'u@example.com', confirmWith: 'password' } as never);
    vi.mocked(identityApi.getMyInstance).mockResolvedValue({ instance: null, servesTenants: false });
    vi.mocked(accountsApi.getRemovalPreview).mockResolvedValue({ email: 'u@example.com', blockers: [] });
    vi.mocked(accountsApi.removeMyAccount).mockResolvedValue({ state: { state: 'running', done: [] }, progress: 'p' });
    vi.mocked(accountsApi.getMyRemovalProgress).mockResolvedValue({ removal: { startedAt: 'then', requestedBy: 'u1', state: { state: 'running', done: [] } }, progress: 'p' });
    show('/remove-account');
    fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'u@example.com' } });
    fireEvent.change(screen.getByLabelText('Your password'), { target: { value: 'my-own-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Delete my account' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Done' }));
    expect(useShellStore.getState().user).toBeNull();
    expect(screen.queryByTestId('remove-account-page')).toBeNull();
  });
});

describe('root\'s Health page, which root\'s alerts link to', () => {
  it('opens for an operator at the address the alerts carry, and stays there', async () => {
    signedInShell();
    vi.mocked(authApi.getMe).mockResolvedValue({ id: 'op', email: 'op@example.com', permissions: { use: true, administer: true } });
    vi.mocked(identityApi.getMyInstance).mockResolvedValue({ instance: null, servesTenants: false });
    show();
    act(() => { router.history.push(ROOT_HEALTH_PAGE); });
    expect(await screen.findByRole('heading', { name: 'Koala admin' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(ROOT_HEALTH_PAGE);
    act(() => { router.history.push('/'); });
  });
});

describe('confirming app destruction', () => {
  const openDestroy = async (deployment: Record<string, unknown>) => {
    vi.mocked(deploymentsApi.listDeployments).mockResolvedValue([deployment] as never);
    show();
    await waitFor(() => expect(deploymentsApi.listDeployments).toHaveBeenCalled());
    useShellStore.getState().setConfirmDestroy({ type: 'app', id: String(deployment.id), name: String(deployment.name) });
  };

  beforeEach(() => {
    signedInShell();
    useShellStore.setState({ confirmDestroy: null });
    vi.mocked(identityApi.getMyInstance).mockResolvedValue({ instance: null, servesTenants: true });
    vi.mocked(clustersApi.listClusters).mockResolvedValue([]);
    vi.mocked(credentialsApi.listProviders).mockResolvedValue([]);
    vi.mocked(deploymentsApi.destroyResource).mockResolvedValue(undefined);
  });

  it('asks whether to keep or remove the downloaded model for a model-server app, defaulting to keep', async () => {
    await openDestroy({ id: 'vllm-1', name: 'qwen', appType: 'vllm', clusterId: 'machine-desk', status: 'running', vllmModel: 'amd/Qwen3.8-27B' });
    const checkbox = await screen.findByLabelText(/Also remove downloaded model/i) as HTMLInputElement;
    expect(checkbox.checked).toBe(false);
    expect(screen.getByText(/amd\/Qwen3\.8-27B/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Confirm Delete' }));
    await waitFor(() => expect(deploymentsApi.destroyResource).toHaveBeenCalledWith('vllm-1'));

    vi.mocked(deploymentsApi.destroyResource).mockClear();
    useShellStore.getState().setConfirmDestroy({ type: 'app', id: 'vllm-1', name: 'qwen' });
    const again = await screen.findByLabelText(/Also remove downloaded model/i) as HTMLInputElement;
    expect(again.checked).toBe(false);
    fireEvent.click(again);
    expect(again.checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Delete' }));
    await waitFor(() => expect(deploymentsApi.destroyResource).toHaveBeenCalledWith('vllm-1', { removeModel: true }));
  });

  it('asks whether to keep or remove the downloaded model for a radiance app, defaulting to keep', async () => {
    await openDestroy({ id: 'rad-1', name: 'rad-qwen', appType: 'radiance', clusterId: 'machine-desk', status: 'running', radianceModel: 'Qwen/Qwen3-32B-FP8' });
    const checkbox = await screen.findByLabelText(/Also remove downloaded model/i) as HTMLInputElement;
    expect(checkbox.checked).toBe(false);
    expect(screen.getByText(/Qwen\/Qwen3-32B-FP8/)).toBeInTheDocument();

    fireEvent.click(checkbox);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Delete' }));
    await waitFor(() => expect(deploymentsApi.destroyResource).toHaveBeenCalledWith('rad-1', { removeModel: true }));
  });

  it('does not show the model cache option when destroying a non-model app', async () => {
    await openDestroy({ id: 'odoo-1', name: 'shop', appType: 'odoo', clusterId: 'machine-desk', status: 'running' });
    expect(await screen.findByText('Confirm Destruction')).toBeInTheDocument();
    expect(screen.queryByLabelText(/Also remove downloaded model/i)).toBeNull();
  });

  it('closes without destroying on Cancel and resets the model removal choice when opened again', async () => {
    await openDestroy({ id: 'vllm-1', name: 'qwen', appType: 'vllm', clusterId: 'machine-desk', status: 'running', vllmModel: 'amd/Qwen3.8-27B' });
    const checkbox = await screen.findByLabelText(/Also remove downloaded model/i) as HTMLInputElement;
    fireEvent.click(checkbox);
    expect(checkbox.checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText('Confirm Destruction')).toBeNull();
    expect(deploymentsApi.destroyResource).not.toHaveBeenCalled();

    useShellStore.getState().setConfirmDestroy({ type: 'app', id: 'vllm-1', name: 'qwen' });
    const reopened = await screen.findByLabelText(/Also remove downloaded model/i) as HTMLInputElement;
    expect(reopened.checked).toBe(false);
  });

  it('tells the person whether a destroyed app\'s downloaded model was removed, kept, or failed to remove, and clears its confirmation', async () => {
    const emit = captureSocket();
    useShellStore.setState({ notifications: [] });
    await openDestroy({ id: 'vllm-1', name: 'qwen', appType: 'vllm', clusterId: 'machine-desk', status: 'running' });
    expect(await screen.findByText('Confirm Destruction')).toBeInTheDocument();

    emit('resource-destroyed', { id: 'vllm-1', name: 'qwen', modelRemoved: true });
    expect(await screen.findByText('qwen was destroyed and its downloaded model was removed from the machine.')).toBeInTheDocument();
    expect(screen.queryByText('Confirm Destruction')).toBeNull();

    emit('resource-destroyed', { id: 'vllm-2', name: 'llama', modelKept: 'still used by chat-2' });
    expect(await screen.findByText('llama was destroyed; downloaded model kept (still used by chat-2).')).toBeInTheDocument();

    emit('resource-destroyed', { id: 'vllm-3', name: 'mistral', modelError: 'permission denied' });
    expect(await screen.findByText('mistral was destroyed, but its downloaded model could not be removed: permission denied')).toBeInTheDocument();
  });

  it('opens the app\'s logs, where its removal is told, once the backend took the removal', async () => {
    await openDestroy({ id: 'odoo-1', name: 'shop', appType: 'odoo', clusterId: 'machine-desk', status: 'running' });
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm Delete' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/apps/odoo-1/logs'));
    expect(await screen.findByRole('tab', { name: 'Logs', selected: true })).toBeInTheDocument();
    expect(screen.queryByText('Confirm Destruction')).toBeNull();
    act(() => { router.history.push('/'); });
  });

  it('leaves the page of an app the backend says is gone, and stays where it is when another app goes', async () => {
    const emit = captureSocket();
    await openDestroy({ id: 'odoo-1', name: 'shop', appType: 'odoo', clusterId: 'machine-desk', status: 'running' });
    act(() => { router.history.push('/apps/odoo-1/settings'); });
    await waitFor(() => expect(router.state.location.pathname).toBe('/apps/odoo-1/settings'));
    emit('resource-destroyed', { id: 'other', name: 'blog' });
    expect(await screen.findByText(/blog/)).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/apps/odoo-1/settings');
    emit('resource-destroyed', { id: 'odoo-1', name: 'shop' });
    await waitFor(() => expect(router.state.location.pathname).toBe('/apps'));
    act(() => { router.history.push('/'); });
  });
});
