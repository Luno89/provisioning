import { useState } from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import AppPage, { type AppTab } from './index';
import * as deploymentsApi from '../../api/deployments';
import * as modelsApi from '../../../models/api';
import type { Cluster } from '../../../infrastructure/types/cluster';
import type { Deployment } from '../../types/deployment';
import { logSocket } from '../../../../test/log-socket';
import { TOOL_CALL_PARSERS } from '../../../../test/tool-call-parsers';
import { useShellStore } from '../../../platform';

vi.mock('../../api/deployments', async (importOriginal) => ({
  ...(await importOriginal<typeof deploymentsApi>()),
  useDeploymentPods: vi.fn(() => ({ pods: [], namespace: 'odoo', checkedAt: Date.now() })),
  useHelmStatus: vi.fn(() => ({ data: undefined })),
  useDiagnostics: vi.fn(() => ({ data: undefined })),
  useResourcePlan: vi.fn(() => ({ data: undefined })),
  useInitialLogs: vi.fn(() => ({ data: undefined })),
  getAppSignIn: vi.fn(async () => [{ describe: 'The Hermes dashboard', login: 'admin', password: 'made-for-this-app' }]),
  useAppCatalogue: vi.fn(() => ({ data: [
    { id: 'odoo', deploysFromSpec: false, uiDefaults: { native: { webRepo: '', webTag: '', dbRepo: '', dbTag: '' }, hasDatabase: true, strategies: ['native'], pinned: 'Odoo 20.0' } },
    { id: 'radiance', deploysFromSpec: false, uiDefaults: { native: { webRepo: '', webTag: '', dbRepo: '', dbTag: '' }, hasDatabase: false, strategies: ['native'], gpuOnly: true, pinned: 'Radiance 2.10.0' } },
  ], isLoading: false })),
}));
vi.mock('../../../projects', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../projects')>()),
  AppPeople: ({ app, name }: { app: string; name: string }) => <p data-testid="app-people-of">{app} {name}</p>,
}));
vi.mock('../../../models/api', async (importOriginal) => ({
  ...(await importOriginal<typeof modelsApi>()),
  ...(await import('../../../../test/tool-call-parsers')).modelServerHooks(),
}));
vi.mock('../../../monitoring', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../monitoring')>()),
  AppHealth: ({ deploymentId }: { deploymentId: string }) => <p data-testid="app-health-of">{deploymentId}</p>,
}));

const useHelmStatus = vi.mocked(deploymentsApi.useHelmStatus);
const useDiagnostics = vi.mocked(deploymentsApi.useDiagnostics);
const useInitialLogs = vi.mocked(deploymentsApi.useInitialLogs);

const deployment = (over: Partial<Deployment> = {}): Deployment => ({
  id: 'd1', name: 'odoo-prod', appType: 'odoo', clusterId: 'c1', status: 'running',
  strategy: 'native', ...over,
});

const DEV: Cluster[] = [{ id: 'c1', name: 'dev', machineId: 'dev', status: 'healthy' }];

function Shown({ app, others, first, clusters, onBack }: { app: Deployment; others?: Deployment[]; first: AppTab; clusters: Cluster[]; onBack: () => void }) {
  const [tab, setTab] = useState<AppTab>(first);
  return <AppPage deployment={app} deployments={others ?? [app]} clusters={clusters} tab={tab} onTab={setTab} onBack={onBack} />;
}

const setup = (d: Deployment = deployment(), first: AppTab = 'overview', clusters: Cluster[] = DEV) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onBack = vi.fn();
  render(
    <QueryClientProvider client={qc}>
      <Shown app={d} first={first} clusters={clusters} onBack={onBack} />
    </QueryClientProvider>,
  );
  return { onBack, user: userEvent.setup() };
};

const tabNamed = (name: string) => screen.getByRole('tab', { name });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(modelsApi.useToolCallParsers).mockImplementation(() => ({ data: TOOL_CALL_PARSERS, isError: false }) as never);
});

describe('an app\'s page', () => {
  it('names the app, what it is and the machine it runs on', () => {
    setup();
    expect(screen.getByRole('heading', { level: 1, name: 'odoo-prod' })).toBeInTheDocument();
    expect(screen.getByText('Odoo · on dev')).toBeInTheDocument();
  });

  it('goes back to Apps through its callback', async () => {
    const { onBack, user } = setup();
    await user.click(screen.getByRole('button', { name: 'Back to Apps' }));
    expect(onBack).toHaveBeenCalled();
  });

  it('has five tabs, opens on Overview with how the app goes, and none for modules, which Koala cannot add to a running app', () => {
    setup();
    expect(within(screen.getByRole('tablist', { name: 'odoo-prod' })).getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Overview', 'People', 'Settings', 'Logs', 'Details']);
    expect(tabNamed('Overview')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('app-health-of')).toHaveTextContent('d1');
  });

  it('offers Open on a running app that has a page of its own, and none on one that has no page or is not running', () => {
    setup(deployment({ url: 'http://odoo.local' }));
    expect(screen.getByRole('link', { name: 'Open' })).toHaveAttribute('href', 'http://odoo.local');
  });

  it.each([
    ['a game server, which has no page', { appType: 'palworld', url: 'http://pal.local' }],
    ['an app still being set up', { status: 'deploying', url: 'http://odoo.local' }],
    ['an app with no address', {}],
  ] as const)('offers no Open on %s', (_what, over) => {
    setup(deployment(over as Partial<Deployment>));
    expect(screen.queryByRole('link', { name: 'Open' })).toBeNull();
  });

  it('says where it is: its addresses, who can open it and the machine it runs on, which opens from there', async () => {
    const { user } = setup(deployment({ isExposedPublicly: true, publicExposureUrl: 'https://odoo.example.com', exposurePath: '/web', isExposedLocally: true, localExposureUrl: 'http://odoo.localhost', publicAccess: 'private' }));
    const where = screen.getByRole('region', { name: 'Where it is' });
    expect(within(where).getByRole('link', { name: 'https://odoo.example.com/web' })).toHaveAttribute('href', 'https://odoo.example.com/web');
    expect(within(where).getByRole('link', { name: 'http://odoo.localhost/web' })).toHaveAttribute('href', 'http://odoo.localhost/web');
    expect(within(where).getByText('Private: Koala sign-in required')).toBeInTheDocument();
    expect(within(where).getByRole('link', { name: 'Open dev' })).toHaveAttribute('href', '#/machines/c1/details');
    await user.click(within(where).getByRole('button', { name: 'People' }));
    expect(tabNamed('People')).toHaveAttribute('aria-selected', 'true');
  });

  it('says an app with no address has none, and that anyone may open one made public', () => {
    setup();
    expect(within(screen.getByRole('region', { name: 'Where it is' })).getByText('No address yet. Give it one under Settings.')).toBeInTheDocument();
    setup(deployment({ id: 'd2', name: 'blog', isExposedPublicly: true, publicExposureUrl: 'https://blog.example.com', publicAccess: 'public' }));
    expect(screen.getByText('Public: anyone with the address')).toBeInTheDocument();
  });

  it('says a machine that is gone is gone, rather than naming none', () => {
    setup(deployment(), 'overview', []);
    expect(screen.getByText('Odoo · on a machine that is gone')).toBeInTheDocument();
  });
});

describe('removing an app', () => {
  beforeEach(() => { useShellStore.setState({ confirmDestroy: null }); });

  it('is asked for under Settings, and asks first', async () => {
    const { user } = setup(deployment(), 'settings');
    await user.click(screen.getByRole('button', { name: 'Remove…' }));
    expect(useShellStore.getState().confirmDestroy).toEqual({ type: 'app', id: 'd1', name: 'odoo-prod', isAbort: false });
  });

  it('is stopping its set-up while it is still being set up', async () => {
    const { user } = setup(deployment({ status: 'deploying' }), 'settings');
    await user.click(screen.getByRole('button', { name: 'Stop setting it up…' }));
    expect(useShellStore.getState().confirmDestroy).toEqual({ type: 'app', id: 'd1', name: 'odoo-prod', isAbort: true });
  });
});

describe('the app\'s People', () => {
  const exposed = deployment({ isExposedLocally: true, localExposureUrl: 'http://books.localhost' });

  it('offers whoever may manage people the app\'s own People, on their tab', () => {
    useShellStore.setState({ user: { id: 'ann', email: 'ann@example.com', permissions: { 'manage-people': true } } as never });
    setup(exposed, 'people');
    expect(screen.getByTestId('app-people-of').textContent).toBe('d1 odoo-prod');
  })

  it('offers no one else the app\'s People, and says who shares it', () => {
    useShellStore.setState({ user: { id: 'bo', email: 'bo@example.com', permissions: { 'manage-people': false } } as never });
    setup(exposed, 'people');
    expect(screen.queryByTestId('app-people-of')).toBeNull();
    expect(screen.getByText('Only someone who manages this Koala\'s people can share an app.')).toBeInTheDocument();
  })

  it('says an app with no address is shared once it has one, as it could be shared only then before', () => {
    useShellStore.setState({ user: { id: 'ann', email: 'ann@example.com', permissions: { 'manage-people': true } } as never });
    setup(deployment(), 'people');
    expect(screen.queryByTestId('app-people-of')).toBeNull();
    expect(screen.getByText('odoo-prod has no address yet, so there is nothing to share. Give it one under Settings.')).toBeInTheDocument();
  })
});

describe('what an app\'s page could not read', () => {
  const failed = (message: string) => ({ data: undefined, isLoading: false, isError: true, error: new Error(message), refetch: vi.fn(async () => undefined) });
  const hooks = [useHelmStatus, useDiagnostics, useInitialLogs, vi.mocked(deploymentsApi.useDeploymentPods), vi.mocked(deploymentsApi.useAppCatalogue), vi.mocked(modelsApi.useTabbyImageTags)] as const;
  const made = hooks.map((hook) => hook.getMockImplementation());
  afterEach(() => { hooks.forEach((hook, index) => hook.mockImplementation(made[index] as never)); });

  it.each([
    ['release', 'details', undefined, () => useHelmStatus, /Fetching Helm/],
    ['diagnostics', 'logs', 'Checks Koala ran', () => useDiagnostics, /Scanning cluster for errors/],
    ['provisioning logs', 'logs', undefined, () => useInitialLogs, /Loading flow/],
  ] as const)('says it could not read its %s with Try again, rather than that it is still reading them', async (what, tab, log, hook, claim) => {
    const read = failed('Request failed with status code 502');
    hook().mockReturnValue(read as never);
    const { user } = setup(deployment(), tab);
    if (log) await user.click(screen.getByRole('button', { name: log }));
    const notice = screen.getByRole('alert');
    expect(notice).toHaveTextContent(`Koala could not read its ${what}: Request failed with status code 502`);
    if (claim.source !== '^$') expect(screen.queryByText(claim)).toBeNull();
    await user.click(within(notice).getByRole('button', { name: 'Try again' }));
    expect(read.refetch).toHaveBeenCalled();
  });

  it('says it could not read the pods rather than that none are running', async () => {
    const retry = vi.fn();
    vi.mocked(deploymentsApi.useDeploymentPods).mockReturnValue({ pods: [], namespace: undefined, checkedAt: 0, unread: { what: 'pods', error: new Error('Request failed with status code 502'), retry } });
    const { user } = setup(deployment(), 'logs');
    await user.click(screen.getByRole('button', { name: 'The app\'s own log' }));
    const notice = screen.getByRole('alert');
    expect(notice).toHaveTextContent('Koala could not read its pods: Request failed with status code 502');
    expect(screen.queryByText('No pods detected.')).toBeNull();
    await user.click(within(notice).getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalled();
  });

  it('says it could not read which TabbyAPI images this machine holds, with Try again, rather than marking none cached', async () => {
    const retry = vi.fn();
    vi.mocked(modelsApi.useTabbyImageTags).mockReturnValue({ options: [{ tag: '', cached: false, label: 'the build Koala pins' }], loading: false, cachedUnread: { what: 'TabbyAPI images on this machine', error: new Error('Request failed with status code 502'), retry } });
    const { user } = setup(deployment({ appType: 'tabbyapi', tabbyModel: 'org/model' } as Partial<Deployment>), 'settings');
    const notice = screen.getByText('Koala could not read its TabbyAPI images on this machine: Request failed with status code 502').closest('[role="alert"]') as HTMLElement;
    await user.click(within(notice).getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalled();
  });

  it('says it could not read the app catalogue rather than treating the app as one without a database', () => {
    vi.mocked(deploymentsApi.useAppCatalogue).mockReturnValue(failed('Request failed with status code 503') as never);
    setup(deployment(), 'overview');
    expect(screen.getByRole('alert')).toHaveTextContent('Koala could not read its app catalogue: Request failed with status code 503');
  });
});

describe('the tabs', () => {
  it('shows how it was installed, Helm\'s own words, when Details is opened', async () => {
    useHelmStatus.mockReturnValue({ data: { content: 'REVISION: 3' } } as never);
    const { user } = setup(deployment({ strategy: 'helm', vpnEnabled: true, vpnProtocol: 'wireguard' }));
    await user.click(tabNamed('Details'));
    expect(await screen.findByText(/REVISION: 3/)).toBeDefined();
    const facts = screen.getByRole('list', { name: 'What it is' });
    expect(within(facts).getByText('odoo')).toBeInTheDocument();
    expect(within(facts).getByText('helm')).toBeInTheDocument();
    expect(within(facts).getByText('Active (wireguard)')).toBeInTheDocument();
  });

  it('shows the checks Koala ran when they are asked for under Logs', async () => {
    useDiagnostics.mockReturnValue({ data: { content: 'kube-system pod running' } } as never);
    const { user } = setup();
    await user.click(tabNamed('Logs'));
    await user.click(screen.getByRole('button', { name: 'Checks Koala ran' }));
    await waitFor(() => {
      expect(document.body.textContent).toContain('kube-system pod running');
    });
  });

  it('lists the app\'s pods under its own log, says when it last looked, and follows the one picked', async () => {
    vi.mocked(deploymentsApi.useDeploymentPods).mockReturnValue({ pods: [{ metadata: { name: 'odoo-1-a' }, status: { phase: 'Running' } }, { metadata: { name: 'odoo-db-0' }, status: { phase: 'Pending' } }], namespace: 'odoo', checkedAt: Date.now(), unread: undefined } as never);
    const { user } = setup(deployment(), 'logs');
    await user.click(screen.getByRole('button', { name: 'The app\'s own log' }));
    const pods = screen.getByRole('list', { name: 'Parts running' });
    expect(within(pods).getAllByRole('button').map((pod) => pod.textContent)).toEqual(['odoo-1-aRunning', 'odoo-db-0Pending']);
    expect(await within(pods).findByRole('button', { name: /odoo-1-a/, pressed: true })).toBeInTheDocument();
    await user.click(within(pods).getByRole('button', { name: /odoo-db-0/ }));
    expect(within(pods).getByRole('button', { name: /odoo-db-0/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('waiting for logs...')).toBeInTheDocument();
  });

  it('follows how the app is being set up, showing each line once though the server sends its last lines again, on joining and on reconnecting', async () => {
    const socket = logSocket();
    useInitialLogs.mockReturnValue({ data: { content: 'pulling odoo\nstarting odoo\n' } } as never);
    setup(deployment({ status: 'deploying' }), 'logs');
    expect(socket.said).toEqual([['join-room', 'd1']]);
    const lines = () => screen.getAllByText(/odoo$/, { selector: 'span' }).map((line) => line.textContent);
    socket.hears('log', 'pulling odoo\nstarting odoo\n');
    expect(lines()).toEqual(['pulling odoo', 'starting odoo']);
    socket.hears('log', 'migrating odoo\n');
    expect(lines()).toEqual(['pulling odoo', 'starting odoo', 'migrating odoo']);
    socket.reconnects();
    expect(socket.said.slice(1)).toEqual([['join-room', 'd1']]);
    socket.hears('log', 'starting odoo\nmigrating odoo\nserving odoo\n');
    expect(lines()).toEqual(['pulling odoo', 'starting odoo', 'migrating odoo', 'serving odoo']);
  });

  it('follows the picked part\'s own log, starts it again on another part and after a lost connection, and says when a line last came', async () => {
    const socket = logSocket();
    vi.mocked(deploymentsApi.useDeploymentPods).mockReturnValue({ pods: [{ metadata: { name: 'odoo-1-a' } }, { metadata: { name: 'odoo-db-0' } }], namespace: 'odoo', checkedAt: Date.now(), unread: undefined } as never);
    const { user } = setup(deployment(), 'logs');
    await user.click(screen.getByRole('button', { name: 'The app\'s own log' }));
    const asked = (podName: string) => [['join-kube-room', 'd1'], ['tail-pod', { resourceId: 'd1', podName, namespace: 'odoo' }]];
    expect(socket.said.slice(-2)).toEqual(asked('odoo-1-a'));
    expect(screen.getByText('waiting for logs...')).toBeInTheDocument();
    socket.hears('kube-log', 'GET /web 200\n');
    socket.hears('kube-log', 'GET /shop 200\n');
    expect(screen.getByText('GET /web 200')).toBeInTheDocument();
    expect(screen.getByText('GET /shop 200')).toBeInTheDocument();
    expect(screen.getByText(/^last log /)).toBeInTheDocument();
    socket.reconnects();
    expect(screen.queryByText('GET /web 200')).toBeNull();
    expect(screen.getByText('waiting for logs...')).toBeInTheDocument();
    expect(socket.said.slice(-2)).toEqual(asked('odoo-1-a'));
    socket.hears('kube-log', 'GET /web 200\n');
    await user.click(screen.getByRole('button', { name: /odoo-db-0/ }));
    expect(screen.queryByText('GET /web 200')).toBeNull();
    expect(socket.said.slice(-2)).toEqual(asked('odoo-db-0'));
  });

  it('fetches each tab\'s data only while that tab is open', () => {
    setup(deployment(), 'overview');
    expect(useHelmStatus).not.toHaveBeenCalledWith('d1', true);
    expect(useDiagnostics).not.toHaveBeenCalledWith('d1', true);
    expect(vi.mocked(deploymentsApi.useDeploymentPods)).not.toHaveBeenCalledWith('d1', true);
  });

  it('opens on the tab it was told to', () => {
    setup(deployment(), 'logs');
    expect(tabNamed('Logs')).toHaveAttribute('aria-selected', 'true');
    expect(useInitialLogs).toHaveBeenCalledWith(expect.anything(), true);
  });
});

describe('a failed deployment', () => {
  it('fetches the provisioning log on Overview, where the reason actually is', () => {
    setup(deployment({ status: 'failed' }), 'overview');
    expect(useInitialLogs).toHaveBeenCalledWith(expect.anything(), true);
  });

  it('opens the whole log from there', async () => {
    const { user } = setup(deployment({ status: 'failed', failure: 'the chart did not install' }), 'overview');
    await user.click(screen.getByRole('button', { name: 'See the whole log' }));
    expect(tabNamed('Logs')).toHaveAttribute('aria-selected', 'true');
  });

  it('shows what a deploy went ahead on without knowing, on a running app too', () => {
    setup(deployment({ status: 'running', deployNotes: ['Memory is sized for an assumed 20 GB model: Hugging Face could not be asked how big org/model is (it answered 503).'] }), 'overview');
    expect(screen.getByTestId('deploy-notes').textContent).toContain('Memory is sized for an assumed 20 GB model');
  });

  it('says where Immich\'s smart search and face recognition run, as its owner picked', () => {
    setup(deployment({ appType: 'immich', status: 'running' }), 'overview');
    expect(screen.getByTestId('photo-recognition').textContent).toBe('Smart search and face recognition run on the CPU.');
  });

  it('says why a part of a running app does not run, without calling the app broken', () => {
    const why = 'photo recognition is not running: immich-machine-learning-a waits for room: 0/1 nodes are available: 1 Insufficient nvidia.com/gpu.';
    setup(deployment({ appType: 'immich', status: 'running', immichGpu: 'nvidia', gpuResource: 'nvidia.com/gpu', healthReason: why }), 'overview');
    expect(screen.getByRole('status', { name: 'What of it does not run' })).toHaveTextContent(why);
    expect(screen.getByTestId('photo-recognition')).toHaveTextContent('are set to run on one NVIDIA GPU');
    expect(screen.queryByText('Deployed, but not running')).toBeNull();
  });

  it('says nothing of the kind for a running app whose every part runs', () => {
    setup(deployment({ status: 'running', healthReason: '' }), 'overview');
    expect(screen.queryByRole('status', { name: 'What of it does not run' })).toBeNull();
  });

  it('does not fetch it for a healthy one on the same tab', () => {
    setup(deployment({ status: 'running' }), 'overview');
    expect(useInitialLogs).toHaveBeenCalledWith(expect.anything(), false);
  });

  it('shows why it failed in full, the reasons Koala read from its pods and the end of their log included, above the end of the deploy log', () => {
    const failure = [
      'the AMD device plugin cannot run on desk: amdgpu-x: CrashLoopBackOff, on 3 tries. The AMD device plugin itself crashed: its log, below, ends in a Go panic, a fault of the plugin and not of the driver.',
      'amdgpu-x last ended with exit code 2 (Error)',
      'the end of its log before it last ended:',
      'panic: runtime error: invalid memory address or nil pointer dereference',
    ].join('\n');
    useInitialLogs.mockReturnValue({ data: { content: '[gpus] the AMD device plugin is not running its new spec yet' } } as never);
    setup(deployment({ status: 'failed', failure }), 'overview');
    expect(screen.getByTestId('deploy-failure').textContent).toBe(failure);
  });
});

describe('a deployed app that is not running', () => {
  it('shows why as Koala read it from its pods, and sends nobody to kubectl for it', () => {
    const healthReason = 'odoo-1-a: CrashLoopBackOff, on 3 tries\nodoo-1-a last ended with exit code 1 (Error)\nthe end of its log before it last ended:\npsycopg2.OperationalError: could not connect to server';
    setup(deployment({ status: 'unhealthy', healthReason }), 'overview');
    expect(document.body.textContent).toContain('psycopg2.OperationalError: could not connect to server');
    expect(document.body.textContent).not.toContain('kubectl');
  });

  it('says a model server Koala stopped was stopped and why, and opens its settings to deploy it again', async () => {
    const healthReason = 'the model server ran out of GPU memory while warming up, the same way twice, so it will not start as it is set up\ntorch.OutOfMemoryError: HIP out of memory.';
    const { user } = setup(deployment({ name: 'chat', appType: 'vllm', status: 'unhealthy', healthReason, serverStopped: true }), 'overview');
    expect(screen.getByRole('heading', { name: 'Stopped: the model server will not start as it is set up' })).toBeDefined();
    expect(document.body.textContent).toContain('Koala stopped it so it no longer holds the GPU.');
    expect(document.body.textContent).toContain('torch.OutOfMemoryError: HIP out of memory.');
    expect(document.body.textContent).not.toContain('The pod is left in place');
    await user.click(screen.getByRole('button', { name: 'Change its settings and deploy again' }));
    expect(tabNamed('Settings')).toHaveAttribute('aria-selected', 'true');
  });
});

describe('a model server while it starts', () => {
  const vllm = (startup: NonNullable<Deployment['startup']>) => deployment({ name: 'chat', appType: 'vllm', status: 'deploying', startup });

  it('shows the download live: bytes of the total, rate, time left and the file', () => {
    setup(vllm({ phase: 'downloading', download: { done: 8_100_000_000, total: 19_000_000_000, file: 'model-00002-of-00004.safetensors', bytesPerSecond: 98_000_000, stalled: false } }));
    const panel = screen.getByRole('region', { name: 'How the model server starts' });
    expect(panel.textContent).toContain('Downloading the model');
    expect(panel.textContent).toContain('8.1 GB of 19.0 GB');
    expect(panel.textContent).toContain('98 MB/s');
    expect(panel.textContent).toContain('about 2 min left');
    expect(panel.textContent).toContain('model-00002-of-00004.safetensors');
    expect(panel.textContent).not.toContain('stalled');
  });

  it('says a download whose bytes stopped coming has stalled, with no time left guessed', () => {
    setup(vllm({ phase: 'downloading', download: { done: 8_100_000_000, total: 19_000_000_000, file: 'model-00002-of-00004.safetensors', bytesPerSecond: 0, stalled: true } }));
    const panel = screen.getByRole('region', { name: 'How the model server starts' });
    expect(panel.textContent).toContain('The download has stalled: no bytes have come in a while. It goes on as soon as they do.');
    expect(panel.textContent).not.toContain('left');
  });

  it('shows the phase the server is in among the ones it goes through, and nothing once it is no longer starting', () => {
    setup(vllm({ phase: 'compiling' }));
    const panel = screen.getByRole('region', { name: 'How the model server starts' });
    const steps = Array.from(panel.querySelectorAll('li'));
    expect(steps.map((step) => step.textContent)).toEqual(['Downloading the model', 'Loading weights', 'Compiling', 'Warming up', 'Ready']);
    expect(steps.filter((step) => step.getAttribute('aria-current') === 'step').map((step) => step.textContent)).toEqual(['Compiling']);
  });

  it('is not shown for an app that is no longer starting', () => {
    setup(deployment({ name: 'chat', appType: 'vllm', status: 'running' }));
    expect(screen.queryByRole('region', { name: 'How the model server starts' })).toBeNull();
  });
});

describe('an app\'s sign-in', () => {
  it('is shown on asking for an app Koala made one for, read fresh from the backend', async () => {
    const { user } = setup(deployment({ id: 'h1', name: 'hermes', appType: 'hermes' }));
    expect(screen.queryByText('made-for-this-app')).toBeNull();
    await user.click(screen.getByText('Show sign-in'));
    expect(await screen.findByText('made-for-this-app')).toBeDefined();
    expect(screen.getByText('The Hermes dashboard')).toBeDefined();
    expect(screen.getByText('admin')).toBeDefined();
    expect(vi.mocked(deploymentsApi.getAppSignIn)).toHaveBeenCalledWith('h1');
  });

  it('is offered for Odoo, whose administrator password Koala made', () => {
    setup();
    expect(screen.getByText('Show sign-in')).toBeDefined();
  });

  it('is not offered for an app with no sign-in Koala made', () => {
    setup(deployment({ id: 'w1', name: 'blog', appType: 'wordpress' }));
    expect(screen.queryByText('Show sign-in')).toBeNull();
  });

  it('is offered for Radiance, and its page discloses seccomp unconfined, unlimited memlock, its pinned build, weight load progress and settings', async () => {
    const patched = vi.spyOn(deploymentsApi, 'patchDeploymentConfig').mockResolvedValue({} as never);
    setup(deployment({
      id: 'r1', name: 'radeon-llama', appType: 'radiance', status: 'deploying',
      radianceModel: 'meta-llama/Llama-3.2-3B-Instruct', radianceGpuCount: 1, radianceKvCacheDtype: 'bf16',
      startup: { phase: 'loading-weights', load: { phase: 'reading', readBytes: 8_000_000_000, totalBytes: 32_000_000_000 } },
    }));
    expect(screen.getByText('Show sign-in')).toBeInTheDocument();
    expect(screen.getByText(/seccomp=unconfined/i)).toBeInTheDocument();
    expect(screen.getByText(/memlock/i)).toBeInTheDocument();
    expect(screen.getByText(/Radiance 2\.10\.0/)).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Model weight load' })).toHaveAttribute('aria-valuenow', '25');
    expect(screen.getByText('8.0 GB of 32.0 GB')).toBeInTheDocument();

    const { user } = setup(deployment({
      id: 'r2', name: 'radeon-ready', appType: 'radiance', status: 'running',
      radianceModel: 'StillDeadcode/minicpm5-2b-iq8r', radianceFile: 'minicpm5-2b-iq8r.rad', radiancePipeline: 'text-generation', radianceGpuCount: 1, radianceKvCacheDtype: 'bf16',
    }), 'settings', [{ id: 'c1', name: 'dev', machineId: 'dev', status: 'healthy', gpus: [{ vendor: 'amd', model: 'AMD Radeon AI PRO R9700', memoryMiB: 32624, count: 2, runtime: true }] }]);
    expect(screen.getByText('Serves minicpm5-2b-iq8r.rad of StillDeadcode/minicpm5-2b-iq8r, which does text-generation.')).toBeInTheDocument();
    expect(screen.getByLabelText(/^\.rad File/i)).toHaveValue('minicpm5-2b-iq8r.rad');
    await user.clear(screen.getByLabelText(/HuggingFace Model ID/i));
    await user.type(screen.getByLabelText(/HuggingFace Model ID/i), 'StillDeadcode/qwen3.8-27b-iqr-v4');
    await user.clear(screen.getByLabelText(/^\.rad File/i));
    await user.type(screen.getByLabelText(/^\.rad File/i), 'qwen3.8-27b-iq4r-v4.rad');
    await user.selectOptions(screen.getByLabelText(/GPU Count/i), '2');
    await user.type(screen.getByLabelText(/HuggingFace Token/i), 'hf_secret_123');
    await user.type(screen.getByLabelText(/Max Model Length/i), '65536');
    await user.selectOptions(screen.getByLabelText(/KV Cache/i), 'i8');
    await user.type(screen.getByLabelText(/Max Concurrent Sequences/i), '16');
    await user.click(screen.getByRole('button', { name: /Save & Restart/ }));
    expect(patched).toHaveBeenCalledWith('r2', expect.objectContaining({
      radianceModel: 'StillDeadcode/qwen3.8-27b-iqr-v4',
      radianceFile: 'qwen3.8-27b-iq4r-v4.rad',
      radianceGpuCount: 2,
      radianceHfToken: 'hf_secret_123',
      radianceMaxModelLen: 65536,
      radianceKvCacheDtype: 'i8',
      radianceMaxNumSeqs: 16,
    }));
  });
});

describe('an app\'s network exposure', () => {
  const exposing = () => {
    const expose = vi.spyOn(deploymentsApi, 'exposeDeployment').mockResolvedValue(undefined);
    const unexpose = vi.spyOn(deploymentsApi, 'unexposeDeployment').mockResolvedValue(undefined);
    const route = vi.spyOn(deploymentsApi, 'setExposurePath').mockResolvedValue(undefined);
    return { expose, unexpose, route };
  };

  it('says both its .localhost and public addresses sit behind Koala sign-in by default', () => {
    setup(deployment(), 'settings');
    expect(screen.getByText(/both behind Koala sign-in unless you make it public/)).toBeInTheDocument();
  });

  it('gives a running app an address on this computer or a public one, each on its own', async () => {
    const { expose } = exposing();
    const { user } = setup(deployment(), 'settings');
    await user.click(screen.getByRole('button', { name: 'Expose Publicly' }));
    expect(expose).toHaveBeenCalledWith('d1', 'public');
    await user.click(screen.getByRole('button', { name: 'Expose Locally' }));
    expect(expose).toHaveBeenCalledWith('d1', 'local');
  });

  it('takes either address away again, shows each address it has, and saves the path its address opens on', async () => {
    const { unexpose, route } = exposing();
    const { user } = setup(deployment({ isExposedPublicly: true, publicExposureUrl: 'https://odoo.example.com', isExposedLocally: true, localExposureUrl: 'http://odoo.localhost', exposureUrl: 'https://odoo.example.com', exposurePath: '/web' }), 'settings');
    const address = screen.getByRole('region', { name: 'Address' });
    expect(within(address).getByRole('link', { name: /https:\/\/odoo\.example\.com\/web/ })).toHaveAttribute('href', 'https://odoo.example.com/web');
    expect(within(address).getByRole('link', { name: /http:\/\/odoo\.localhost\/web/ })).toHaveAttribute('href', 'http://odoo.localhost/web');
    await user.click(within(address).getByRole('button', { name: 'Unexpose Publicly' }));
    expect(unexpose).toHaveBeenCalledWith('d1', 'public');
    await user.click(within(address).getByRole('button', { name: 'Unexpose Locally' }));
    expect(unexpose).toHaveBeenCalledWith('d1', 'local');
    const path = within(address).getByLabelText('Target Route Path');
    expect(path).toHaveValue('/web');
    await user.clear(path);
    await user.type(path, '/shop');
    await user.click(within(address).getByRole('button', { name: 'Save Route' }));
    expect(route).toHaveBeenCalledWith('d1', '/shop');
  });

  it('offers no address to an app that is not running, and says why', () => {
    setup(deployment({ status: 'deploying' }), 'settings');
    expect(screen.getByText('Exposure controls are only available when the deployment is running.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Expose Publicly' })).toBeNull();
  });

  it('tells players of a game server where to connect, in place of an address', () => {
    setup(deployment({ appType: 'palworld' }), 'overview', [{ id: 'c1', name: 'dev', machineId: 'dev', status: 'healthy', meshIp: '100.64.0.7' }]);
    expect(screen.getByRole('heading', { name: 'How players connect' })).toBeInTheDocument();
    expect(screen.getByText('100.64.0.7:8211')).toBeInTheDocument();
    expect(screen.queryByText('No address yet. Give it one under Settings.')).toBeNull();
  });
});

describe('vLLM\'s tool calling in an app\'s settings', () => {
  const served = (over: Partial<Deployment> = {}) => deployment({ appType: 'vllm', vllmModel: 'Qwen/Qwen3-8B', vllmGpuCount: 1, vllmGpuVendor: 'nvidia', ...over } as Partial<Deployment>);

  it('shows an app served without it as off, and turning it on saves the parser chosen from the model with the rest as deployed', async () => {
    const patched = vi.spyOn(deploymentsApi, 'patchDeploymentConfig').mockResolvedValue({} as never);
    const { user } = setup(served(), 'settings');
    expect(screen.getByLabelText(/^Serve tool calling/)).not.toBeChecked();
    expect(screen.getByText('Without tool calling, Koala\'s chats cannot run on this model.')).toBeInTheDocument();
    await user.click(screen.getByLabelText(/^Serve tool calling/));
    expect(screen.getByRole('option', { name: 'Chosen from the model\'s card: hermes' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Save & Restart/ }));
    expect(patched).toHaveBeenCalledWith('d1', expect.objectContaining({ vllmModel: 'Qwen/Qwen3-8B', vllmGpuCount: 1, vllmToolCallingEnabled: true, vllmToolCallParser: '' }));
  });

  it('says why the parsers Koala knows could not be listed, and still offers the one chosen from the model', async () => {
    vi.mocked(modelsApi.useToolCallParsers).mockReturnValue({ data: undefined, isError: true, error: Object.assign(new Error('Request failed with status code 503'), { response: { status: 503, data: { error: 'Koala\'s database is not answering since 10:02: connection refused' } } }) } as never);
    const { user } = setup(served(), 'settings');
    await user.click(screen.getByLabelText(/^Serve tool calling/));
    expect(screen.getByRole('alert')).toHaveTextContent('Koala could not read its tool call parsers: Koala\'s database is not answering since 10:02: connection refused');
    expect(screen.getByRole('option', { name: 'Chosen from the model\'s card: hermes' })).toBeInTheDocument();
  });

  it('shows the settings of the app it is switched to, not those of the one before', () => {
    const first = served();
    const second = served({ id: 'd2', name: 'mistral', vllmModel: 'mistralai/Mistral-7B-Instruct-v0.3', vllmToolCallingEnabled: true, vllmToolCallParser: 'mistral' } as Partial<Deployment>);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const shown = (d: Deployment) => (
      <QueryClientProvider client={qc}>
        <AppPage deployment={d} deployments={[first, second]} clusters={DEV} tab="settings" onTab={vi.fn()} onBack={vi.fn()} />
      </QueryClientProvider>
    );
    const { rerender } = render(shown(first));
    expect(screen.getByDisplayValue('Qwen/Qwen3-8B')).toBeInTheDocument();
    expect(screen.getByLabelText(/^Serve tool calling/)).not.toBeChecked();
    rerender(shown(second));
    expect(screen.getByDisplayValue('mistralai/Mistral-7B-Instruct-v0.3')).toBeInTheDocument();
    expect(screen.getByLabelText(/^Serve tool calling/)).toBeChecked();
    expect((screen.getByLabelText(/^Tool Call Parser/) as HTMLSelectElement).value).toBe('mistral');
  });

  it('asks for a parser for a model it does not know, and saves nothing until one is picked', async () => {
    const patched = vi.spyOn(deploymentsApi, 'patchDeploymentConfig').mockResolvedValue({} as never);
    const { user } = setup(served({ vllmModel: 'someone/their-own-model' }), 'settings');
    await user.click(screen.getByLabelText(/^Serve tool calling/));
    expect(screen.getByText('someone/their-own-model\'s chat template has no tool call format Koala knows: pick a parser, or turn tool calling off')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Save & Restart/ })).toBeDisabled();
    await user.selectOptions(screen.getByLabelText(/^Tool Call Parser/), 'mistral');
    await user.click(screen.getByRole('button', { name: /Save & Restart/ }));
    expect(patched).toHaveBeenCalledWith('d1', expect.objectContaining({ vllmToolCallingEnabled: true, vllmToolCallParser: 'mistral' }));
  });
});

describe('the GPUs a model server\'s settings offer', () => {
  const card = (vendor: 'nvidia' | 'amd', count: number) => ({ vendor, model: `${vendor} card`, memoryMiB: 24576, count, runtime: true });
  const machine = (...gpus: NonNullable<Cluster['gpus']>): Cluster => ({ id: 'c1', name: 'rig', machineId: 'rig', status: 'healthy', gpus });
  const offered = (label: string) => within(screen.getByLabelText(label)).getAllByRole('option').map((option) => option.textContent);

  it.each([
    ['vllm', { vllmModel: 'org/model', vllmGpuCount: 1, vllmGpuVendor: 'nvidia' }, card('nvidia', 3)],
    ['tabbyapi', { tabbyModel: 'org/model', tabbyGpuCount: 1 }, card('nvidia', 3)],
    ['radiance', { radianceModel: 'org/model', radianceFile: 'm.rad', radianceGpuCount: 1 }, card('amd', 3)],
  ] as const)('are as many as the machine %s runs on has', (appType, settings, gpu) => {
    setup(deployment({ appType, ...settings } as Partial<Deployment>), 'settings', [machine(gpu)]);
    expect(offered('GPU Count')).toEqual(['1 GPU', '2 GPUs', '3 GPUs']);
  });

  it('follow the vendor picked for vLLM, taking a count that vendor has', async () => {
    const patched = vi.spyOn(deploymentsApi, 'patchDeploymentConfig').mockResolvedValue({} as never);
    const { user } = setup(deployment({ appType: 'vllm', vllmModel: 'org/model', vllmGpuCount: 2, vllmGpuVendor: 'nvidia' } as Partial<Deployment>), 'settings', [machine(card('nvidia', 2), card('amd', 1))]);
    expect(offered('GPU Vendor')).toEqual(['NVIDIA', 'AMD']);
    await user.selectOptions(screen.getByLabelText('GPU Vendor'), 'amd');
    expect(offered('GPU Count')).toEqual(['1 GPU']);
    await user.click(screen.getByRole('button', { name: /Save & Restart/ }));
    expect(patched).toHaveBeenCalledWith('d1', expect.objectContaining({ vllmGpuVendor: 'amd', vllmGpuCount: 1 }));
  });

  it.each([
    ['vllm', { vllmModel: 'org/model', vllmGpuCount: 1, vllmGpuVendor: 'nvidia' }, card('nvidia', 3), 'vllmGpuCount'],
    ['tabbyapi', { tabbyModel: 'org/model', tabbyGpuCount: 1 }, card('nvidia', 3), 'tabbyGpuCount'],
    ['radiance', { radianceModel: 'org/model', radianceFile: 'm.rad', radianceGpuCount: 1 }, card('amd', 3), 'radianceGpuCount'],
  ] as const)('save the count picked for %s', async (appType, settings, gpu, saved) => {
    const patched = vi.spyOn(deploymentsApi, 'patchDeploymentConfig').mockResolvedValue({} as never);
    const { user } = setup(deployment({ appType, ...settings } as Partial<Deployment>), 'settings', [machine(gpu)]);
    await user.selectOptions(screen.getByLabelText('GPU Count'), '2 GPUs');
    await user.click(screen.getByRole('button', { name: /Save & Restart/ }));
    expect(patched).toHaveBeenCalledWith('d1', expect.objectContaining({ [saved]: 2 }));
  });

  it('say why there are none to give, still showing what the app was given', () => {
    setup(deployment({ appType: 'vllm', vllmModel: 'org/model', vllmGpuCount: 2, vllmGpuVendor: 'nvidia' } as Partial<Deployment>), 'settings', [{ ...machine(), gpuProblems: ['nvidia-smi does not answer'] }]);
    expect(offered('GPU Count')).toEqual(['2 GPUs, which rig cannot give now']);
    expect(screen.getByText(/^rig shows no GPU: nvidia-smi does not answer\./)).toBeInTheDocument();
  });
});

describe('where Immich\'s photo recognition runs, in its settings', () => {
  const photos = (over: Partial<Deployment> = {}) => deployment({ name: 'photos', appType: 'immich', ...over });
  const rig: Cluster = { id: 'c1', name: 'rig', machineId: 'rig', status: 'healthy', gpus: [{ vendor: 'nvidia', model: 'RTX 3090', memoryMiB: 24576, count: 1, runtime: true }] };

  it('starts on what was picked and saves the pick', async () => {
    const patched = vi.spyOn(deploymentsApi, 'patchDeploymentConfig').mockResolvedValue({} as never);
    const { user } = setup(photos(), 'settings', [rig]);
    const pick = screen.getByLabelText('Photo recognition runs on');
    expect(pick).toHaveValue('none');
    await user.selectOptions(pick, 'nvidia');
    await user.click(screen.getByRole('button', { name: /Save & Restart/ }));
    expect(patched).toHaveBeenCalledWith('d1', expect.objectContaining({ immichGpu: 'nvidia' }));
    await waitFor(() => expect(tabNamed('Logs')).toHaveAttribute('aria-selected', 'true'));
  });

  it('says why a change was refused, and stays on the settings', async () => {
    vi.spyOn(deploymentsApi, 'patchDeploymentConfig').mockRejectedValue(new Error('This app asks for 1 NVIDIA GPU, and rig shows none: nvidia-smi does not answer.'));
    const { user } = setup(photos({ immichGpu: 'nvidia' }), 'settings', [{ ...rig, gpus: [] }]);
    expect(screen.getByRole('option', { name: 'One NVIDIA GPU, which rig cannot give now' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Save & Restart/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Nothing was changed: This app asks for 1 NVIDIA GPU, and rig shows none: nvidia-smi does not answer.');
    expect(screen.getByLabelText('Photo recognition runs on')).toBeInTheDocument();
  });
});

describe('what a running app\'s settings change', () => {
  it.each([
    ['vllm', { vllmModel: 'me/private', vllmGpuCount: 1, vllmGpuVendor: 'nvidia' }, 'vllmHfToken'],
    ['tabbyapi', { tabbyModel: 'me/private', tabbyGpuCount: 1 }, 'tabbyHfToken'],
  ] as const)('sends a new Hugging Face token for %s only when one is typed', async (appType, settings, field) => {
    const patched = vi.spyOn(deploymentsApi, 'patchDeploymentConfig').mockResolvedValue({} as never);
    const { user } = setup(deployment({ appType, ...settings } as Partial<Deployment>), 'settings');
    await user.type(screen.getByLabelText('HuggingFace Token'), 'hf_new');
    await user.click(screen.getByRole('button', { name: /Save & Restart/ }));
    expect(patched).toHaveBeenLastCalledWith('d1', expect.objectContaining({ [field]: 'hf_new' }));
    await user.click(screen.getByRole('tab', { name: 'Settings' }));
    await user.click(screen.getByRole('button', { name: /Save & Restart/ }));
    expect(patched.mock.lastCall![1]).not.toHaveProperty(field);
  });

  it('turns Open WebUI\'s web search off', async () => {
    const patched = vi.spyOn(deploymentsApi, 'patchDeploymentConfig').mockResolvedValue({} as never);
    const { user } = setup(deployment({ appType: 'openwebui', webuiEnableWebSearch: true } as Partial<Deployment>), 'settings');
    const search = screen.getByRole('switch', { name: 'Web Search' });
    expect(search).toBeChecked();
    await user.click(search);
    expect(search).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: /Save & Restart/ }));
    expect(patched).toHaveBeenCalledWith('d1', expect.objectContaining({ webuiEnableWebSearch: false }));
  });
});

describe('an app\'s volumes in its settings', () => {
  it('shows each volume the server says the app keeps, with its size, and saves only the new size typed for one', async () => {
    const patched = vi.spyOn(deploymentsApi, 'patchDeploymentConfig').mockResolvedValue({} as never);
    const volumes = [{ key: '/metadata', size: '2Gi' }, { key: '/config', size: '1Gi' }, { key: '/audiobooks', size: '20Gi' }];
    const { user } = setup(deployment({ name: 'books', appType: 'audiobookshelf', volumes } as Partial<Deployment>), 'settings');
    for (const path of ['/metadata', '/config', '/audiobooks']) expect(screen.getByText(`Mounted at ${path}`)).toBeInTheDocument();
    expect(screen.getByText('Current: 20Gi')).toBeInTheDocument();
    expect(screen.getByText('Current: 1Gi')).toBeInTheDocument();
    expect(screen.queryByText('Library Volume')).toBeNull();
    expect(screen.queryByText('No Volumes to Resize')).toBeNull();
    await user.type(screen.getByLabelText('Target Size:', { selector: '#vol-size-\\/audiobooks' }), '50Gi');
    await user.type(screen.getByLabelText('Target Size:', { selector: '#vol-size-\\/config' }), '3Gi');
    await user.clear(screen.getByLabelText('Target Size:', { selector: '#vol-size-\\/config' }));
    await user.click(screen.getByRole('button', { name: /Save & Restart/ }));
    expect(patched).toHaveBeenCalledWith('d1', expect.objectContaining({ storage: { '/audiobooks': '50Gi' } }));
  });

  it('says Koala resizes none of an app\'s volumes when the server lists none for it, never that the app keeps none, as for Open WebUI, whose disk Koala makes at one size', () => {
    setup(deployment({ name: 'chat', appType: 'openwebui', volumes: [] } as Partial<Deployment>), 'settings');
    expect(screen.getByText('No Volumes to Resize')).toBeInTheDocument();
    expect(screen.getByText('Koala does not resize this app\'s volumes.')).toBeInTheDocument();
  });

  it('says the size a running resize is growing a volume to, beside the size it has', () => {
    setup(deployment({ name: 'films', appType: 'jellyfin', status: 'deploying', volumes: [{ key: '/media', size: '20Gi', growingTo: '50Gi' }] } as Partial<Deployment>), 'settings');
    expect(screen.getByText('Current: 20Gi')).toBeInTheDocument();
    expect(screen.getByText('Growing to 50Gi')).toBeInTheDocument();
  });

  it('says why a resize was refused as that resize\'s own outcome, the app still running at the size it had', () => {
    const why = '/media of films stays 20Gi: desk keeps it on the storage class local-path, which does not let a volume grow';
    setup(deployment({ name: 'films', appType: 'jellyfin', status: 'running', volumes: [{ key: '/media', size: '20Gi' }], resizeRefused: { asked: { '/media': '50Gi' }, why, at: '2026-12-20T10:00:00.000Z' } } as Partial<Deployment>), 'settings');
    expect(screen.getByRole('status', { name: 'Resize refused' })).toHaveTextContent(`Growing /media to 50Gi was refused: ${why}`);
    expect(screen.getByText('Current: 20Gi')).toBeInTheDocument();
  });

  it('says a volume whose size its chart picks has no size Koala knows, never a guessed one', () => {
    setup(deployment({ name: 'blog', appType: 'wordpress', strategy: 'helm', volumes: [{ key: 'db', size: '8Gi' }, { key: 'web' }] } as Partial<Deployment>), 'settings');
    expect(screen.getByText('Current: 8Gi')).toBeInTheDocument();
    expect(screen.getByText('Current: the size its chart picks')).toBeInTheDocument();
    expect(screen.queryByText('Current: 5Gi')).toBeNull();
  });
});

describe('the image of an app whose build Koala pins', () => {
  it('says which build Odoo runs, offers no image or database image to change, and saves none', async () => {
    const patched = vi.spyOn(deploymentsApi, 'patchDeploymentConfig').mockResolvedValue({} as never);
    const { user } = setup(deployment({ appType: 'odoo' }), 'settings');
    expect(screen.getByText('Runs Odoo 20.0, the build Koala pins.')).toBeInTheDocument();
    expect(screen.queryByText('Docker Repository')).toBeNull();
    expect(screen.queryByText('Database Repository')).toBeNull();
    await user.click(screen.getByRole('button', { name: /Save & Restart/ }));
    const patch = patched.mock.calls[0]![1] as Record<string, unknown>;
    for (const field of ['webRepo', 'webTag', 'dbRepo', 'dbTag']) expect(patch).not.toHaveProperty(field);
  });
});

describe('TabbyAPI\'s memory', () => {
  it('says what to set when the model\'s size could not be read, instead of sizing it on a guess', () => {
    vi.mocked(deploymentsApi.useResourcePlan).mockReturnValue({ data: { applicable: true, unsized: 'Koala could not read how big org/model is from Hugging Face (it answered 503), so it cannot size the memory it needs.' } } as never);
    setup(deployment({ appType: 'tabbyapi', tabbyModel: 'org/model' } as Partial<Deployment>), 'settings');
    expect(screen.getByText('Koala could not read how big org/model is from Hugging Face (it answered 503), so it cannot size the memory it needs.')).toBeInTheDocument();
  });

  it('says it could not read the memory plan, with Try again, rather than offering only an example to type', async () => {
    const refetch = vi.fn(async () => undefined);
    vi.mocked(deploymentsApi.useResourcePlan).mockReturnValue({ data: undefined, isError: true, error: new Error('Request failed with status code 502'), refetch } as never);
    const { user } = setup(deployment({ appType: 'tabbyapi', tabbyModel: 'org/model' } as Partial<Deployment>), 'settings');
    const notice = screen.getByRole('alert');
    expect(notice).toHaveTextContent('Koala could not read its memory plan: Request failed with status code 502');
    await user.click(within(notice).getByRole('button', { name: 'Try again' }));
    expect(refetch).toHaveBeenCalled();
  });

  it('says the plan was not checked against the machine when the machine has not said how much memory it has', () => {
    const unbudgeted = 'desk has not said how much memory it has, so whether this fits there is not checked: its agent is from before machines reported their size, or it has not connected since. Once it connects with a current agent, it says.';
    vi.mocked(deploymentsApi.useResourcePlan).mockReturnValue({ data: { applicable: true, memoryLimit: '17G', shmSize: '5Gi', cpuLimit: '10', basis: '3.7 GiB of weights', unbudgeted } } as never);
    setup(deployment({ appType: 'tabbyapi', tabbyModel: 'org/model' } as Partial<Deployment>), 'settings');
    expect(screen.getByRole('alert')).toHaveTextContent(unbudgeted);
  });
});
