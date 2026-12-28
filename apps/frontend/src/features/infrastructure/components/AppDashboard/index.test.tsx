import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import AppDashboard from './index';
import * as deploymentsApi from '../../api/deployments';
import * as modelsApi from '../../../models/api';
import type { Cluster } from '../../types/cluster';
import type { Deployment } from '../../types/deployment';
import { TOOL_CALL_PARSERS } from '../../../../test/tool-call-parsers';
import { useShellStore } from '../../../platform';

vi.mock('../../api/deployments', async (importOriginal) => ({
  ...(await importOriginal<typeof deploymentsApi>()),
  useDeploymentPods: vi.fn(() => ({ pods: [], namespace: 'odoo', checkedAt: Date.now() })),
  useHelmStatus: vi.fn(() => ({ data: undefined })),
  useDiagnostics: vi.fn(() => ({ data: undefined })),
  useAvailableModules: vi.fn(() => ({ data: [], isLoading: false })),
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

const useHelmStatus = vi.mocked(deploymentsApi.useHelmStatus);
const useDiagnostics = vi.mocked(deploymentsApi.useDiagnostics);
const useInitialLogs = vi.mocked(deploymentsApi.useInitialLogs);

const deployment = (over: Partial<Deployment> = {}): Deployment => ({
  id: 'd1', name: 'odoo-prod', appType: 'odoo', clusterId: 'c1', status: 'running',
  strategy: 'native', ...over,
});

const setup = (d: Deployment = deployment(), initialTab: Parameters<typeof AppDashboard>[0]['initialTab'] = 'general', clusters: Cluster[] = [{ id: 'c1', name: 'dev', machineId: 'dev', status: 'healthy' }]) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={qc}>
      <AppDashboard
        target={{ type: 'app', id: d.id }}
        deployment={d}
        deployments={[d]}
        clusters={clusters}
        cluster={null}
        initialTab={initialTab}
        onClose={onClose}
      />
    </QueryClientProvider>,
  );
  return { onClose, user: userEvent.setup() };
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(modelsApi.useToolCallParsers).mockImplementation(() => ({ data: TOOL_CALL_PARSERS, isError: false }) as never);
});

describe('the dashboard', () => {
  it('names the deployment it is showing', () => {
    setup();
    expect(screen.getByText(/odoo-prod/)).toBeDefined();
  });

  it('closes through its callback rather than App\'s setter', () => {
    const { onClose } = setup();
    screen.getByLabelText('Close dashboard').click();
    expect(onClose).toHaveBeenCalled();
  });
});

describe('the app\'s People', () => {
  const exposed = deployment({ isExposedLocally: true, localExposureUrl: 'http://books.localhost' });

  it('offers whoever may manage people the app\'s own People, under its access', () => {
    useShellStore.setState({ user: { id: 'ann', email: 'ann@example.com', permissions: { 'manage-people': true } } as never });
    setup(exposed);
    expect(screen.getByTestId('app-people-of').textContent).toBe('d1 odoo-prod');
  })

  it('offers no one else the app\'s People', () => {
    useShellStore.setState({ user: { id: 'bo', email: 'bo@example.com', permissions: { 'manage-people': false } } as never });
    setup(exposed);
    expect(screen.queryByTestId('app-people-of')).toBeNull();
  })
});

describe('what the dashboard could not read', () => {
  const failed = (message: string) => ({ data: undefined, isLoading: false, isError: true, error: new Error(message), refetch: vi.fn(async () => undefined) });
  const hooks = [useHelmStatus, useDiagnostics, useInitialLogs, vi.mocked(deploymentsApi.useAvailableModules), vi.mocked(deploymentsApi.useDeploymentPods), vi.mocked(deploymentsApi.useAppCatalogue), vi.mocked(modelsApi.useTabbyImageTags)] as const;
  const made = hooks.map((hook) => hook.getMockImplementation());
  afterEach(() => { hooks.forEach((hook, index) => hook.mockImplementation(made[index] as never)); });

  it.each([
    ['release', 'helm', () => useHelmStatus, /Fetching Helm/],
    ['diagnostics', 'diagnostics', () => useDiagnostics, /Scanning cluster for errors/],
    ['provisioning logs', 'provision', () => useInitialLogs, /Loading flow/],
    ['modules', 'modules', () => vi.mocked(deploymentsApi.useAvailableModules), /^$/],
  ] as const)('says it could not read its %s with Try again, rather than that it is still reading them', async (what, tab, hook, claim) => {
    const read = failed('Request failed with status code 502');
    hook().mockReturnValue(read as never);
    const { user } = setup(deployment(), tab);
    const notice = screen.getByRole('alert');
    expect(notice).toHaveTextContent(`Koala could not read its ${what}: Request failed with status code 502`);
    if (claim.source !== '^$') expect(screen.queryByText(claim)).toBeNull();
    await user.click(within(notice).getByRole('button', { name: 'Try again' }));
    expect(read.refetch).toHaveBeenCalled();
  });

  it('says it could not read the pods rather than that none are running', async () => {
    const retry = vi.fn();
    vi.mocked(deploymentsApi.useDeploymentPods).mockReturnValue({ pods: [], namespace: undefined, checkedAt: 0, unread: { what: 'pods', error: new Error('Request failed with status code 502'), retry } });
    const { user } = setup(deployment(), 'app');
    const notice = screen.getByRole('alert');
    expect(notice).toHaveTextContent('Koala could not read its pods: Request failed with status code 502');
    expect(screen.queryByText('No pods detected.')).toBeNull();
    await user.click(within(notice).getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalled();
  });

  it('says it could not read which TabbyAPI images this machine holds, with Try again, rather than marking none cached', async () => {
    const retry = vi.fn();
    vi.mocked(modelsApi.useTabbyImageTags).mockReturnValue({ options: [{ tag: '', cached: false, label: 'the build Koala pins' }], loading: false, cachedUnread: { what: 'TabbyAPI images on this machine', error: new Error('Request failed with status code 502'), retry } });
    const { user } = setup(deployment({ appType: 'tabbyapi', tabbyModel: 'org/model' } as Partial<Deployment>), 'storage');
    const notice = screen.getByText('Koala could not read its TabbyAPI images on this machine: Request failed with status code 502').closest('[role="alert"]') as HTMLElement;
    await user.click(within(notice).getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalled();
  });

  it('says it could not read the app catalogue rather than treating the app as one without a database', () => {
    vi.mocked(deploymentsApi.useAppCatalogue).mockReturnValue(failed('Request failed with status code 503') as never);
    setup(deployment(), 'general');
    expect(screen.getByRole('alert')).toHaveTextContent('Koala could not read its app catalogue: Request failed with status code 503');
  });
});

describe('the tabs', () => {
  it('shows Helm output when that tab is opened', async () => {
    useHelmStatus.mockReturnValue({ data: { content: 'REVISION: 3' } } as never);
    const { user } = setup();
    await user.click(screen.getByText('Helm Status'));
    expect(await screen.findByText(/REVISION: 3/)).toBeDefined();
  });

  it('shows diagnostics when that tab is opened', async () => {
    useDiagnostics.mockReturnValue({ data: { content: 'kube-system pod running' } } as never);
    const { user } = setup();
    await user.click(screen.getByText('Diagnostics'));
    await waitFor(() => {
      expect(document.body.textContent).toContain('kube-system pod running');
    });
  });

  it('fetches each tab\'s data only while that tab is open', () => {
    setup(deployment(), 'general');
    expect(useHelmStatus).toHaveBeenCalledWith('d1', false);
    expect(useDiagnostics).toHaveBeenCalledWith('d1', false);
  });

  it('opens on the tab it was told to', () => {
    setup(deployment(), 'provision');
    expect(useInitialLogs).toHaveBeenCalledWith(expect.anything(), true);
  });
});

describe('a failed deployment', () => {
  it('fetches the provisioning log on the General tab, where the reason actually is', () => {
    setup(deployment({ status: 'failed' }), 'general');
    expect(useInitialLogs).toHaveBeenCalledWith(expect.anything(), true);
  });

  it('shows what a deploy went ahead on without knowing, on a running app too', () => {
    setup(deployment({ status: 'running', deployNotes: ['Memory is sized for an assumed 20 GB model: Hugging Face could not be asked how big org/model is (it answered 503).'] }), 'general');
    expect(screen.getByTestId('deploy-notes').textContent).toContain('Memory is sized for an assumed 20 GB model');
  });

  it('says where Immich\'s smart search and face recognition run, as its owner picked', () => {
    setup(deployment({ appType: 'immich', status: 'running' }), 'general');
    expect(screen.getByTestId('photo-recognition').textContent).toBe('Smart search and face recognition run on the CPU.');
  });

  it('says why a part of a running app does not run, without calling the app broken', () => {
    const why = 'photo recognition is not running: immich-machine-learning-a waits for room: 0/1 nodes are available: 1 Insufficient nvidia.com/gpu.';
    setup(deployment({ appType: 'immich', status: 'running', immichGpu: 'nvidia', gpuResource: 'nvidia.com/gpu', healthReason: why }), 'general');
    expect(screen.getByRole('status', { name: 'What of it does not run' })).toHaveTextContent(why);
    expect(screen.getByTestId('photo-recognition')).toHaveTextContent('are set to run on one NVIDIA GPU');
    expect(screen.queryByText('Deployed, but not running')).toBeNull();
  });

  it('says nothing of the kind for a running app whose every part runs', () => {
    setup(deployment({ status: 'running', healthReason: '' }), 'general');
    expect(screen.queryByRole('status', { name: 'What of it does not run' })).toBeNull();
  });

  it('does not fetch it for a healthy one on the same tab', () => {
    setup(deployment({ status: 'running' }), 'general');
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
    setup(deployment({ status: 'failed', failure }), 'general');
    expect(screen.getByTestId('deploy-failure').textContent).toBe(failure);
  });
});

describe('a deployed app that is not running', () => {
  it('shows why as Koala read it from its pods, and sends nobody to kubectl for it', () => {
    const healthReason = 'odoo-1-a: CrashLoopBackOff, on 3 tries\nodoo-1-a last ended with exit code 1 (Error)\nthe end of its log before it last ended:\npsycopg2.OperationalError: could not connect to server';
    setup(deployment({ status: 'unhealthy', healthReason }), 'general');
    expect(document.body.textContent).toContain('psycopg2.OperationalError: could not connect to server');
    expect(document.body.textContent).not.toContain('kubectl');
  });

  it('says a model server Koala stopped was stopped and why, and opens its settings to deploy it again', async () => {
    const healthReason = 'the model server ran out of GPU memory while warming up, the same way twice, so it will not start as it is set up\ntorch.OutOfMemoryError: HIP out of memory.';
    const { user } = setup(deployment({ name: 'chat', appType: 'vllm', status: 'unhealthy', healthReason, serverStopped: true }), 'general');
    expect(screen.getByRole('heading', { name: 'Stopped: the model server will not start as it is set up' })).toBeDefined();
    expect(document.body.textContent).toContain('Koala stopped it so it no longer holds the GPU.');
    expect(document.body.textContent).toContain('torch.OutOfMemoryError: HIP out of memory.');
    expect(document.body.textContent).not.toContain('The pod is left in place');
    await user.click(screen.getByRole('button', { name: 'Change its settings and deploy again' }));
    expect(screen.getByRole('button', { name: /Config/ }).className).toContain('border-blue-500');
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
    }), 'storage', [{ id: 'c1', name: 'dev', machineId: 'dev', status: 'healthy', gpus: [{ vendor: 'amd', model: 'AMD Radeon AI PRO R9700', memoryMiB: 32624, count: 2, runtime: true }] }]);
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
  it('says both its .localhost and public addresses sit behind Koala sign-in by default', () => {
    setup();
    expect(screen.getByText(/both behind Koala sign-in unless you make it public/)).toBeInTheDocument();
  });
});

describe('vLLM\'s tool calling in an app\'s settings', () => {
  const served = (over: Partial<Deployment> = {}) => deployment({ appType: 'vllm', vllmModel: 'Qwen/Qwen3-8B', vllmGpuCount: 1, vllmGpuVendor: 'nvidia', ...over } as Partial<Deployment>);

  it('shows an app served without it as off, and turning it on saves the parser chosen from the model with the rest as deployed', async () => {
    const patched = vi.spyOn(deploymentsApi, 'patchDeploymentConfig').mockResolvedValue({} as never);
    const { user } = setup(served(), 'storage');
    expect(screen.getByLabelText(/^Serve tool calling/)).not.toBeChecked();
    expect(screen.getByText('Without tool calling, Koala\'s chats cannot run on this model.')).toBeInTheDocument();
    await user.click(screen.getByLabelText(/^Serve tool calling/));
    expect(screen.getByRole('option', { name: 'Chosen from the model\'s card: hermes' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Save & Restart/ }));
    expect(patched).toHaveBeenCalledWith('d1', expect.objectContaining({ vllmModel: 'Qwen/Qwen3-8B', vllmGpuCount: 1, vllmToolCallingEnabled: true, vllmToolCallParser: '' }));
  });

  it('says why the parsers Koala knows could not be listed, and still offers the one chosen from the model', async () => {
    vi.mocked(modelsApi.useToolCallParsers).mockReturnValue({ data: undefined, isError: true, error: Object.assign(new Error('Request failed with status code 503'), { response: { status: 503, data: { error: 'Koala\'s database is not answering since 10:02: connection refused' } } }) } as never);
    const { user } = setup(served(), 'storage');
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
        <AppDashboard target={{ type: 'app', id: d.id }} deployment={d} deployments={[first, second]} clusters={[{ id: 'c1', name: 'dev', machineId: 'dev', status: 'healthy' }]} cluster={null} initialTab="storage" onClose={vi.fn()} />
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
    const { user } = setup(served({ vllmModel: 'someone/their-own-model' }), 'storage');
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
    setup(deployment({ appType, ...settings } as Partial<Deployment>), 'storage', [machine(gpu)]);
    expect(offered('GPU Count')).toEqual(['1 GPU', '2 GPUs', '3 GPUs']);
  });

  it('follow the vendor picked for vLLM, taking a count that vendor has', async () => {
    const patched = vi.spyOn(deploymentsApi, 'patchDeploymentConfig').mockResolvedValue({} as never);
    const { user } = setup(deployment({ appType: 'vllm', vllmModel: 'org/model', vllmGpuCount: 2, vllmGpuVendor: 'nvidia' } as Partial<Deployment>), 'storage', [machine(card('nvidia', 2), card('amd', 1))]);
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
    const { user } = setup(deployment({ appType, ...settings } as Partial<Deployment>), 'storage', [machine(gpu)]);
    await user.selectOptions(screen.getByLabelText('GPU Count'), '2 GPUs');
    await user.click(screen.getByRole('button', { name: /Save & Restart/ }));
    expect(patched).toHaveBeenCalledWith('d1', expect.objectContaining({ [saved]: 2 }));
  });

  it('say why there are none to give, still showing what the app was given', () => {
    setup(deployment({ appType: 'vllm', vllmModel: 'org/model', vllmGpuCount: 2, vllmGpuVendor: 'nvidia' } as Partial<Deployment>), 'storage', [{ ...machine(), gpuProblems: ['nvidia-smi does not answer'] }]);
    expect(offered('GPU Count')).toEqual(['2 GPUs, which rig cannot give now']);
    expect(screen.getByText(/^rig shows no GPU: nvidia-smi does not answer\./)).toBeInTheDocument();
  });
});

describe('the modules of an app that takes none', () => {
  it('are said to be none, with nothing to apply', () => {
    setup(deployment({ name: 'photos', appType: 'immich' }), 'modules');
    expect(screen.getByText('Koala has no modules for this app.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Apply Changes/ })).toBeDisabled();
  });
});

describe('the modules of an app that takes some', () => {
  it('are applied as they are chosen', async () => {
    vi.mocked(deploymentsApi.useAvailableModules).mockReturnValue({ data: [{ id: 'sale', name: 'Sales', summary: '', author: '', version: '1' }], isLoading: false } as never);
    const applied = vi.spyOn(deploymentsApi, 'setDeploymentModules').mockResolvedValue({} as never);
    const { user } = setup(deployment({ modules: ['sale'] }), 'modules');
    await user.click(screen.getByRole('button', { name: /Apply Changes/ }));
    await waitFor(() => expect(applied).toHaveBeenCalledWith('d1', ['sale']));
  });
});

describe('where Immich\'s photo recognition runs, in its settings', () => {
  const photos = (over: Partial<Deployment> = {}) => deployment({ name: 'photos', appType: 'immich', ...over });
  const rig: Cluster = { id: 'c1', name: 'rig', machineId: 'rig', status: 'healthy', gpus: [{ vendor: 'nvidia', model: 'RTX 3090', memoryMiB: 24576, count: 1, runtime: true }] };

  it('starts on what was picked and saves the pick', async () => {
    const patched = vi.spyOn(deploymentsApi, 'patchDeploymentConfig').mockResolvedValue({} as never);
    const { user } = setup(photos(), 'storage', [rig]);
    const pick = screen.getByLabelText('Photo recognition runs on');
    expect(pick).toHaveValue('none');
    await user.selectOptions(pick, 'nvidia');
    await user.click(screen.getByRole('button', { name: /Save & Restart/ }));
    expect(patched).toHaveBeenCalledWith('d1', expect.objectContaining({ immichGpu: 'nvidia' }));
  });

  it('says why a change was refused, and stays on the settings', async () => {
    vi.spyOn(deploymentsApi, 'patchDeploymentConfig').mockRejectedValue(new Error('This app asks for 1 NVIDIA GPU, and rig shows none: nvidia-smi does not answer.'));
    const { user } = setup(photos({ immichGpu: 'nvidia' }), 'storage', [{ ...rig, gpus: [] }]);
    expect(screen.getByRole('option', { name: 'One NVIDIA GPU, which rig cannot give now' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Save & Restart/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Nothing was changed: This app asks for 1 NVIDIA GPU, and rig shows none: nvidia-smi does not answer.');
    expect(screen.getByLabelText('Photo recognition runs on')).toBeInTheDocument();
  });
});

describe('an app\'s volumes in its settings', () => {
  it('shows each volume the server says the app keeps, with its size, and saves only the new size typed for one', async () => {
    const patched = vi.spyOn(deploymentsApi, 'patchDeploymentConfig').mockResolvedValue({} as never);
    const volumes = [{ key: '/metadata', size: '2Gi' }, { key: '/config', size: '1Gi' }, { key: '/audiobooks', size: '20Gi' }];
    const { user } = setup(deployment({ name: 'books', appType: 'audiobookshelf', volumes } as Partial<Deployment>), 'storage');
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
    setup(deployment({ name: 'chat', appType: 'openwebui', volumes: [] } as Partial<Deployment>), 'storage');
    expect(screen.getByText('No Volumes to Resize')).toBeInTheDocument();
    expect(screen.getByText('Koala does not resize this app\'s volumes.')).toBeInTheDocument();
  });

  it('says the size a running resize is growing a volume to, beside the size it has', () => {
    setup(deployment({ name: 'films', appType: 'jellyfin', status: 'deploying', volumes: [{ key: '/media', size: '20Gi', growingTo: '50Gi' }] } as Partial<Deployment>), 'storage');
    expect(screen.getByText('Current: 20Gi')).toBeInTheDocument();
    expect(screen.getByText('Growing to 50Gi')).toBeInTheDocument();
  });

  it('says why a resize was refused as that resize\'s own outcome, the app still running at the size it had', () => {
    const why = '/media of films stays 20Gi: desk keeps it on the storage class local-path, which does not let a volume grow';
    setup(deployment({ name: 'films', appType: 'jellyfin', status: 'running', volumes: [{ key: '/media', size: '20Gi' }], resizeRefused: { asked: { '/media': '50Gi' }, why, at: '2026-12-20T10:00:00.000Z' } } as Partial<Deployment>), 'storage');
    expect(screen.getByRole('status', { name: 'Resize refused' })).toHaveTextContent(`Growing /media to 50Gi was refused: ${why}`);
    expect(screen.getByText('Current: 20Gi')).toBeInTheDocument();
  });

  it('says a volume whose size its chart picks has no size Koala knows, never a guessed one', () => {
    setup(deployment({ name: 'blog', appType: 'wordpress', strategy: 'helm', volumes: [{ key: 'db', size: '8Gi' }, { key: 'web' }] } as Partial<Deployment>), 'storage');
    expect(screen.getByText('Current: 8Gi')).toBeInTheDocument();
    expect(screen.getByText('Current: the size its chart picks')).toBeInTheDocument();
    expect(screen.queryByText('Current: 5Gi')).toBeNull();
  });
});

describe('the image of an app whose build Koala pins', () => {
  it('says which build Odoo runs, offers no image or database image to change, and saves none', async () => {
    const patched = vi.spyOn(deploymentsApi, 'patchDeploymentConfig').mockResolvedValue({} as never);
    const { user } = setup(deployment({ appType: 'odoo' }), 'storage');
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
    setup(deployment({ appType: 'tabbyapi', tabbyModel: 'org/model' } as Partial<Deployment>), 'storage');
    expect(screen.getByText('Koala could not read how big org/model is from Hugging Face (it answered 503), so it cannot size the memory it needs.')).toBeInTheDocument();
  });

  it('says it could not read the memory plan, with Try again, rather than offering only an example to type', async () => {
    const refetch = vi.fn(async () => undefined);
    vi.mocked(deploymentsApi.useResourcePlan).mockReturnValue({ data: undefined, isError: true, error: new Error('Request failed with status code 502'), refetch } as never);
    const { user } = setup(deployment({ appType: 'tabbyapi', tabbyModel: 'org/model' } as Partial<Deployment>), 'storage');
    const notice = screen.getByRole('alert');
    expect(notice).toHaveTextContent('Koala could not read its memory plan: Request failed with status code 502');
    await user.click(within(notice).getByRole('button', { name: 'Try again' }));
    expect(refetch).toHaveBeenCalled();
  });

  it('says the plan was not checked against the machine when the machine has not said how much memory it has', () => {
    const unbudgeted = 'desk has not said how much memory it has, so whether this fits there is not checked: its agent is from before machines reported their size, or it has not connected since. Once it connects with a current agent, it says.';
    vi.mocked(deploymentsApi.useResourcePlan).mockReturnValue({ data: { applicable: true, memoryLimit: '17G', shmSize: '5Gi', cpuLimit: '10', basis: '3.7 GiB of weights', unbudgeted } } as never);
    setup(deployment({ appType: 'tabbyapi', tabbyModel: 'org/model' } as Partial<Deployment>), 'storage');
    expect(screen.getByRole('alert')).toHaveTextContent(unbudgeted);
  });
});
