import { act, render, screen, within } from '@testing-library/react';
import { DEBOUNCE_MS } from '../../../../shared/lib/use-debounce';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AppDeployWizardProps } from './index';
import { AppNew } from '../AppNew';
import { useShellStore } from '../../../platform';
import * as modelsApi from '../../../models/api';
import * as deploymentsApi from '../../api/deployments';
import * as credentialsApi from '../../../infrastructure/api/credentials';
import type { Cluster } from '../../../infrastructure/types/cluster';
import type { Deployment } from '../../types/deployment';
import type { CatalogueEntry } from '../../api/deployments';

const modelServerEntry = (id: string, extra: Partial<NonNullable<CatalogueEntry['uiDefaults']>> = {}): CatalogueEntry => ({
  id,
  deploysFromSpec: false,
  uiDefaults: {
    helm: { webRepo: '', webTag: '', dbRepo: '', dbTag: '' },
    native: { webRepo: '', webTag: '', dbRepo: '', dbTag: '' },
    hasDatabase: false,
    strategies: ['native'],
    gpuOnly: true,
    ...extra,
  },
});

const catalogueFixture: CatalogueEntry[] = [
  {
    id: 'odoo',
    deploysFromSpec: false,
    uiDefaults: {
      native: { webRepo: '', webTag: '', dbRepo: '', dbTag: '' },
      hasDatabase: true,
      strategies: ['native'],
      pinned: 'Odoo 20.0',
    },
  },
  {
    id: 'wordpress',
    deploysFromSpec: false,
    uiDefaults: {
      helm: { webRepo: 'bitnamilegacy/wordpress', webTag: 'latest', dbRepo: 'bitnamilegacy/mariadb', dbTag: 'latest' },
      native: { webRepo: 'library/wordpress', webTag: 'apache', dbRepo: 'library/mariadb', dbTag: 'latest' },
      hasDatabase: true,
      strategies: ['helm', 'native'],
    },
  },
  modelServerEntry('vllm', { native: { webRepo: 'vllm/vllm-openai', webTag: 'v0.32.0', dbRepo: '', dbTag: '' } }),
  modelServerEntry('tabbyapi'),
  modelServerEntry('radiance', { pinned: 'Radiance 2.10.0' }),
  modelServerEntry('immich', { gpuOnly: false, pinned: 'Immich 3.4.2' }),
  {
    id: 'openwebui',
    deploysFromSpec: false,
    uiDefaults: { native: { webRepo: '', webTag: '', dbRepo: '', dbTag: '' }, hasDatabase: false, strategies: ['native'], pinned: 'Open WebUI' },
  },
  {
    id: 'hermes',
    deploysFromSpec: false,
    uiDefaults: { native: { webRepo: '', webTag: '', dbRepo: '', dbTag: '' }, hasDatabase: false, strategies: ['native'], pinned: 'Hermes' },
  },
];

vi.mock('../../api/deployments', async (importOriginal) => ({
  ...(await importOriginal<typeof deploymentsApi>()),
  useAppCatalogue: vi.fn(() => ({ data: catalogueFixture, isLoading: false })),
  useDeployPlan: vi.fn(() => ({ data: undefined, isFetching: false, isError: false, error: null })),
}));

vi.mock('../../../infrastructure/api/credentials', async (importOriginal) => ({
  ...(await importOriginal<typeof credentialsApi>()),
  listProviders: vi.fn(() => Promise.resolve([])),
}));

const modelsApiEmptyPage = {
  tags: [] as string[], page: 1, pageSize: 30, total: 0, totalPages: 1, sort: 'newest' as const,
};

vi.mock('../../../models/api', async (importOriginal) => ({
  ...(await importOriginal<typeof modelsApi>()),
  useImageTags: vi.fn(() => ({ data: modelsApiEmptyPage, isLoading: false, isFetching: false })),
  useHfModelSize: vi.fn(() => ({ data: undefined, isFetching: false, isError: false })),
  useModelSearch: vi.fn(() => ({ data: [], isFetching: false })),
  useRadFiles: vi.fn(() => ({ data: undefined, isFetching: false, isError: false, error: null })),
  useHfBranches: vi.fn(() => ({ data: [], isFetching: false })),
  ...(await import('../../../../test/tool-call-parsers')).modelServerHooks(),
}));

const clusters: Cluster[] = [
  { id: 'c1', name: 'dev', machineId: 'dev', status: 'healthy' },
  { id: 'gpu1', name: 'rig', machineId: 'rig', status: 'healthy', gpus: [{ vendor: 'nvidia', model: 'RTX 3090', memoryMiB: 24576, count: 1, runtime: true }] },
];

let openFormOf: (appType: string) => void = () => undefined;

const choose = (appType: string): void => { openFormOf(appType); };

const setup = (given: Cluster[] = clusters, existing: Deployment[] = [], preset?: AppDeployWizardProps['preset'] & { appType: string }) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onClose = vi.fn();
  const onDeploy = vi.fn();
  useShellStore.setState({ appDeploy: preset ?? null });
  const formOf = (appType: string) => (
    <QueryClientProvider client={qc}>
      <AppNew appType={appType} clusters={given} deployments={existing} onBack={onClose} onDeploy={onDeploy} />
    </QueryClientProvider>
  );
  const shown = render(formOf(preset?.appType ?? 'odoo'));
  openFormOf = (appType) => { shown.rerender(formOf(appType)); };
  return { onClose, onDeploy, user: userEvent.setup() };
};

beforeEach(() => { vi.resetAllMocks(); });

describe('the deploy wizard', () => {
  it('opens on the cluster step, offering the clusters it was given', () => {
    setup();
    expect(screen.getByRole('option', { name: /dev/ })).toBeDefined();
  });

  it('goes back to the catalogue through its callback, not by reaching into App', async () => {
    const { onClose, user } = setup();
    await user.click(screen.getByRole('button', { name: 'Back to Choose an app' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('is a page titled for the app being set up, not a dialog over another page', () => {
    setup();
    expect(screen.getByRole('heading', { level: 1, name: 'Set up Odoo' })).toBeInTheDocument();
    expect(screen.queryByText('Deployment Wizard')).toBeNull();
    expect(screen.queryByLabelText('Close Wizard')).toBeNull();
    choose('wordpress');
    expect(screen.getByRole('heading', { level: 1, name: 'Set up WordPress' })).toBeInTheDocument();
    expect(screen.getByDisplayValue('Wordpress-Production')).toBeDefined();
  });

  it('asks nowhere which app it sets up: the tile chosen says', () => {
    setup();
    expect(screen.queryByLabelText(/application type/i)).toBeNull();
    expect(screen.getAllByRole('combobox').map((field) => field.getAttribute('id'))).toEqual(['wizard-target-cluster']);
  });

  it('starts from a clean slate every time it mounts', () => {
    setup();
    expect(screen.getByDisplayValue('Odoo-Production')).toBeDefined();
  });
});

describe('reaching the parent on deploy', () => {
  async function walkToConfirm(user: ReturnType<typeof userEvent.setup>, appType: string) {
    choose(appType);
    await user.selectOptions(screen.getByLabelText(/target cluster/i), 'c1');
    for (let i = 0; i < 5; i++) {
      const next = screen.queryByRole('button', { name: /^Next/ });
      if (!next) break;
      await user.click(next);
    }
  }

  it('calls onDeploy with the assembled payload when Initiate Deployment is clicked', async () => {
    const { onDeploy, user } = setup();
    await walkToConfirm(user, 'wordpress');

    const initiate = screen.getByRole('button', { name: /Initiate Deployment/ });
    await user.click(initiate);

    expect(onDeploy).toHaveBeenCalledTimes(1);
    const payload = onDeploy.mock.calls[0]![0] as Record<string, unknown>;
    expect(payload.appType).toBe('wordpress');
    expect(payload.clusterId).toBe('c1');
    expect(payload.pgRepo).toBeTruthy();
    expect(payload.pgTag).toBeTruthy();
  });
});

async function walkToModelStep(user: ReturnType<typeof userEvent.setup>, appType: string) {
  choose(appType);
  await user.selectOptions(screen.getByLabelText(/target cluster/i), 'gpu1');
  await user.click(screen.getByRole('button', { name: /^Next/ }));
  await user.click(screen.getByRole('button', { name: /^Next/ }));
}

describe('the model step for vLLM and TabbyAPI', () => {
  const useModelSearch = vi.mocked(modelsApi.useModelSearch);

  it.each(['vllm', 'tabbyapi', 'radiance'])('runs the model search on the step that renders it (%s)', async (appType) => {
    const { user } = setup();
    await walkToModelStep(user, appType);

    expect(screen.getByPlaceholderText(/qwen|llama|mistral/i)).toBeInTheDocument();
    expect(useModelSearch).toHaveBeenLastCalledWith(appType, '', true);
  });

  it.each([
    ['tabbyapi', 'turboderp/Qwen3-27B-exl3'],
    ['vllm', 'Qwen/Qwen2.5-0.5B-Instruct'],
  ])('lists the models the search returns and selects one when clicked (%s)', async (appType, modelId) => {
    useModelSearch.mockReturnValue({
      data: [{ id: modelId, downloads: 42 }], isFetching: false,
    } as unknown as ReturnType<typeof modelsApi.useModelSearch>);

    const { user } = setup();
    await walkToModelStep(user, appType);

    const shortName = modelId.split('/').pop()!;
    expect(screen.getByText(shortName)).toBeInTheDocument();
    expect(screen.getByText(new RegExp(`${modelId.replace('/', '\\/')} · 42 downloads`))).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: new RegExp(shortName) }));
    expect(screen.getByText(modelId)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Next/ }));
    expect(screen.getByLabelText(/^HuggingFace Model ID/)).toHaveValue(modelId);
  });

  it('leaves the search idle for app types that have no model step', async () => {
    const { user } = setup();
    choose('jellyfin');
    await user.selectOptions(screen.getByLabelText(/target cluster/i), 'c1');
    await user.click(screen.getByRole('button', { name: /^Next/ }));
    await user.click(screen.getByRole('button', { name: /^Next/ }));

    expect(useModelSearch).toHaveBeenLastCalledWith('jellyfin', '', false);
  });
});

describe('the cluster step for an app that needs a GPU', () => {
  const offered = (): string[] => Array.from((screen.getByLabelText(/target cluster/i) as HTMLSelectElement).options, (option: HTMLOptionElement) => option.value).filter(Boolean);

  it('offers only the machines that report a GPU, and picks the one there is', () => {
    setup();
    choose('vllm');
    expect(offered()).toEqual(['gpu1']);
    expect((screen.getByLabelText(/target cluster/i) as HTMLSelectElement).value).toBe('gpu1');
    expect(screen.getByText(/Only machines that report a GPU are shown/)).toBeInTheDocument();
  });

  it('says none of the machines reports a GPU, with the problem a machine had reading its GPUs', () => {
    setup([{ id: 'c1', name: 'dev', machineId: 'dev', status: 'healthy', gpus: [], gpuProblems: ['nvidia-smi is installed but does not answer'] }]);
    choose('vllm');
    expect(offered()).toEqual([]);
    expect(screen.getByText(/None of your machines reports a GPU/)).toBeInTheDocument();
    expect(screen.getByText('dev: nvidia-smi is installed but does not answer')).toBeInTheDocument();
  });
});

describe('every field the wizard shows', () => {
  const unnamed = (): string[] => Array.from(document.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input, select, textarea'))
    .filter((field) => !field.labels?.length && !field.getAttribute('aria-label') && !field.getAttribute('aria-labelledby'))
    .map((field) => field.outerHTML.slice(0, 120));

  it.each(['vllm', 'tabbyapi', 'radiance', 'wordpress'])('is named by its label on every step (%s)', async (appType) => {
    const { user } = setup();
    choose(appType);
    if (appType === 'wordpress') await user.selectOptions(screen.getByLabelText(/target cluster/i), 'c1');
    expect(unnamed()).toEqual([]);
    for (let step = 0; step < 5; step++) {
      const next = screen.queryByRole('button', { name: /^Next/ });
      if (!next) break;
      await user.click(next);
      for (const advanced of screen.queryAllByRole('button', { name: /Advanced/ })) await user.click(advanced);
      expect(unnamed()).toEqual([]);
    }
  });
});

describe('where a model server\'s Hugging Face token is kept', () => {
  it.each(['vllm', 'tabbyapi', 'radiance'])('is named by where its key is kept, Settings › Connections (%s)', async (appType) => {
    const { user } = setup();
    choose(appType);
    const said: string[] = [];
    for (let step = 0; step < 5; step++) {
      said.push(document.body.textContent ?? '');
      const next = screen.queryByRole('button', { name: /^Next/ });
      if (!next) break;
      await user.click(next);
    }
    expect(said.join(' ')).toContain('save it in Settings › Connections');
    expect(said.join(' ')).not.toContain('Cloud Accounts');
    expect(said.join(' ')).not.toContain('Cloud providers');
  });
});

describe('the GPUs a model server is offered', () => {
  const options = (label: RegExp): string[] => Array.from((screen.getByLabelText(label) as HTMLSelectElement).options, (option: HTMLOptionElement) => option.value)

  async function walkToGpus(user: ReturnType<typeof userEvent.setup>, appType: string) {
    choose(appType);
    for (let step = 0; step < 3; step++) await user.click(screen.getByRole('button', { name: /^Next/ }));
  }

  it('offers vLLM the vendors and counts the chosen machine reports, never CPU only, and sends what was chosen', async () => {
    const { user, onDeploy } = setup([{ id: 'rig', name: 'rig', machineId: 'rig', status: 'healthy', gpus: [{ vendor: 'nvidia', model: 'RTX 3090', memoryMiB: 24576, count: 2, runtime: true }] }]);
    await walkToGpus(user, 'vllm');
    expect(options(/^GPU Vendor/)).toEqual(['nvidia']);
    expect(options(/^GPU Count/)).toEqual(['1', '2']);
    await user.type(screen.getByLabelText(/^HuggingFace Model ID/), 'Qwen/Qwen2.5-0.5B-Instruct');
    await user.selectOptions(screen.getByLabelText(/^GPU Count/), '2');
    await user.type(screen.getByLabelText(/^Hugging Face Access Token/), 'hf_vllm_tok');
    await user.click(screen.getByRole('button', { name: /^Next/ }));
    await user.click(screen.getByRole('button', { name: /Initiate Deployment/ }));
    const payload = onDeploy.mock.calls[0]![0] as Record<string, unknown>;
    expect(payload).toMatchObject({ appType: 'vllm', clusterId: 'rig', vllmGpuCount: 2, vllmGpuVendor: 'nvidia', vllmModel: 'Qwen/Qwen2.5-0.5B-Instruct', vllmHfToken: 'hf_vllm_tok' });
    expect(payload).not.toHaveProperty('odooTag');
  });

  it('sends TabbyAPI the model, the token for a private one, and the tool call format picked', async () => {
    const { user, onDeploy } = setup();
    await walkToGpus(user, 'tabbyapi');
    await user.clear(screen.getByLabelText(/^HuggingFace Model ID/));
    await user.type(screen.getByLabelText(/^HuggingFace Model ID/), 'me/private-exl3');
    await user.type(screen.getByLabelText(/^Hugging Face Access Token/), 'hf_tabby_tok');
    await user.click(screen.getByRole('button', { name: /Advanced TabbyAPI/ }));
    const format = screen.getByLabelText('Tool Call Format');
    expect(format).toHaveValue('qwen3_coder');
    await user.selectOptions(format, 'mistral');
    await user.click(screen.getByRole('button', { name: /^Next/ }));
    await user.click(screen.getByRole('button', { name: /Initiate Deployment/ }));
    expect(onDeploy.mock.calls[0]![0]).toMatchObject({ appType: 'tabbyapi', tabbyModel: 'me/private-exl3', tabbyHfToken: 'hf_tabby_tok', tabbyToolFormat: 'mistral' });
  });

  const RIG: Cluster = { id: 'rig', name: 'rig', machineId: 'rig', status: 'healthy', gpus: [{ vendor: 'nvidia', model: 'NVIDIA GeForce RTX 3090', memoryMiB: 24576, count: 2, runtime: true }] };
  async function walkToRecognition(user: ReturnType<typeof userEvent.setup>, cluster: string) {
    choose('immich');
    await user.selectOptions(screen.getByLabelText(/target cluster/i), cluster);
    for (let step = 0; step < 2; step++) await user.click(screen.getByRole('button', { name: /^Next/ }));
  }

  it('puts Immich\'s photo recognition on the CPU of a machine with a free GPU unless the person picks the GPU, and says which before it deploys', async () => {
    const { user, onDeploy } = setup([RIG]);
    await walkToRecognition(user, 'rig');
    expect(options(/^Photo recognition runs on/i)).toEqual(['none', 'nvidia']);
    expect(screen.getByLabelText(/^Photo recognition runs on/i)).toHaveValue('none');
    await user.click(screen.getByRole('button', { name: /^Next/ }));
    expect(screen.getByText('the CPU')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Initiate Deployment/ }));
    expect(onDeploy.mock.calls[0]![0]).toMatchObject({ appType: 'immich', clusterId: 'rig', immichGpu: 'none' });
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.selectOptions(screen.getByLabelText(/^Photo recognition runs on/i), 'nvidia');
    await user.click(screen.getByRole('button', { name: /^Next/ }));
    expect(screen.getByText('one of rig\'s NVIDIA GeForce RTX 3090 GPUs')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Initiate Deployment/ }));
    expect(onDeploy.mock.calls[1]![0]).toMatchObject({ appType: 'immich', immichGpu: 'nvidia' });
  });

  it('goes on with Immich on a machine that has no GPU to give, saying why there is only the CPU', async () => {
    const { user } = setup([{ ...RIG, gpus: [] }]);
    await walkToRecognition(user, 'rig');
    expect(options(/^Photo recognition runs on/i)).toEqual(['none']);
    expect(screen.getByText(/^rig shows no GPU: .* Photo recognition runs on the CPU there until then\.$/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Next/ })).toBeEnabled();
  });

  it('goes no further with a GPU picked for another machine until the person picks again, never putting Immich on the CPU by itself', async () => {
    const { user } = setup([RIG, { id: 'c1', name: 'dev', machineId: 'dev', status: 'healthy', gpus: [] }]);
    await walkToRecognition(user, 'rig');
    await user.selectOptions(screen.getByLabelText(/^Photo recognition runs on/i), 'nvidia');
    for (let step = 0; step < 2; step++) await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.selectOptions(screen.getByLabelText(/target cluster/i), 'c1');
    for (let step = 0; step < 2; step++) await user.click(screen.getByRole('button', { name: /^Next/ }));
    expect(screen.getByLabelText(/^Photo recognition runs on/i)).toHaveValue('nvidia');
    expect(screen.getByRole('option', { name: 'One NVIDIA GPU, which dev cannot give now' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Next/ })).toBeDisabled();
    await user.selectOptions(screen.getByLabelText(/^Photo recognition runs on/i), 'none');
    expect(screen.getByRole('button', { name: /^Next/ })).toBeEnabled();
  });

  it('offers no count and goes no further, saying why, when the machine cannot pass its GPUs to a pod', async () => {
    const { user } = setup([{ id: 'rig', name: 'rig', machineId: 'rig', status: 'healthy', gpus: [{ vendor: 'nvidia', model: 'RTX 3090', memoryMiB: 24576, count: 2, runtime: false }] }]);
    await walkToGpus(user, 'vllm');
    expect(options(/^GPU Count/)).toEqual([]);
    expect(screen.getByRole('button', { name: /^Next/ })).toBeDisabled();
    expect(screen.getByText(/rig has 2 NVIDIA GPUs, and pods there cannot be given them yet: NVIDIA's CDI support is not installed/)).toBeInTheDocument();
  });

  it('offers TabbyAPI the NVIDIA GPUs the machine reports, and no CPU only, which it has not', async () => {
    const { user } = setup([{ id: 'rig', name: 'rig', machineId: 'rig', status: 'healthy', gpus: [{ vendor: 'nvidia', model: 'RTX 3090', memoryMiB: 24576, count: 1, runtime: true }] }]);
    await walkToGpus(user, 'tabbyapi');
    expect(options(/^GPU Count/)).toEqual(['1']);
    expect((screen.getByLabelText(/^GPU Count/) as HTMLSelectElement).value).toBe('1');
  });

  it('offers Radiance AMD GPUs with its advanced KV cache dtype and max sequences, and refuses an NVIDIA-only machine naming what runs there', async () => {
    const { user: nvidiaUser } = setup([{ id: 'rig', name: 'rig', machineId: 'rig', status: 'healthy', gpus: [{ vendor: 'nvidia', model: 'RTX 3090', memoryMiB: 24576, count: 1, runtime: true }] }]);
    await walkToGpus(nvidiaUser, 'radiance');
    expect(options(/^GPU Count/)).toEqual([]);
    expect(screen.getByText(/rig has no AMD GPU/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Next/ })).toBeDisabled();
  });

  it('deploys Radiance on an AMD machine with no model until one is picked', async () => {
    const { user } = setup([{ id: 'radeon', name: 'radeon', machineId: 'radeon', status: 'healthy', gpus: [{ vendor: 'amd', model: 'AMD Radeon AI PRO R9700', memoryMiB: 32624, count: 2, runtime: true }] }]);
    await walkToGpus(user, 'radiance');
    expect(options(/^GPU Count/)).toEqual(['1', '2']);
    expect(screen.getByText(/Name the model Radiance serves to go on\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Next/ })).toBeDisabled();
  });
});

describe('picking a StillDeadcode .rad model for Radiance', () => {
  const radeon: Cluster[] = [{ id: 'radeon', name: 'radeon', machineId: 'radeon', status: 'healthy', gpus: [{ vendor: 'amd', model: 'AMD Radeon AI PRO R9700', memoryMiB: 32624, count: 2, runtime: true }] }];
  const QWEN = 'StillDeadcode/qwen3.8-27b-iqr-v4';
  const IMAGE = 'StillDeadcode/radiance-qwen-image-2.1-fp8';
  const useRadFiles = vi.mocked(modelsApi.useRadFiles);
  const useDeployPlan = vi.mocked(deploymentsApi.useDeployPlan);

  beforeEach(() => {
    vi.mocked(modelsApi.useModelSearch).mockReturnValue({
      data: [{ id: QWEN, likes: 1, pipeline: 'image-text-to-text', lastModified: '2026-12-14T17:03:21.000Z' }, { id: IMAGE, likes: 1, pipeline: 'text-to-image', lastModified: '2026-12-10T08:40:00.000Z' }], isFetching: false,
    } as unknown as ReturnType<typeof modelsApi.useModelSearch>);
    useRadFiles.mockImplementation((repo: string) => ({
      data: repo === QWEN
        ? [{ file: 'qwen3.8-27b-iq2r-v4.rad', bytes: 11811160064 }, { file: 'qwen3.8-27b-iq4r-v4.rad', bytes: 17179869184 }]
        : repo === IMAGE ? [{ file: 'qwen-image-2.1-fp8.rad', bytes: 21474836480 }] : undefined,
      isFetching: false, isError: false, error: null,
    }) as unknown as ReturnType<typeof modelsApi.useRadFiles>);
  });

  async function walkToModels(user: ReturnType<typeof userEvent.setup>) {
    choose('radiance');
    await user.click(screen.getByRole('button', { name: /^Next/ }));
    await user.click(screen.getByRole('button', { name: /^Next/ }));
  }

  it('offers StillDeadcode\'s models with what each does, and asks which .rad file of a model with several to serve', async () => {
    const { user, onDeploy } = setup(radeon);
    await walkToModels(user);
    expect(screen.getByText(/Radiance serves StillDeadcode's \.rad models/)).toBeInTheDocument();
    expect(screen.getByText(`${QWEN} · image-text-to-text · updated 2026-12-14`)).toBeInTheDocument();
    expect(screen.getByText(`${IMAGE} · text-to-image · updated 2026-12-10`)).toBeInTheDocument();
    expect(screen.queryByText(/downloads/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /qwen3\.8-27b-iqr-v4/ }));
    expect(useRadFiles).toHaveBeenLastCalledWith(QWEN, true);
    await user.click(screen.getByRole('button', { name: /qwen3\.8-27b-iq4r-v4\.rad.*17\.2 GB/ }));
    await user.click(screen.getByRole('button', { name: /^Next/ }));
    expect(screen.getByText(/Serves qwen3\.8-27b-iq4r-v4\.rad of StillDeadcode\/qwen3\.8-27b-iqr-v4, a 17\.2 GB download/)).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText(/^GPU Count/), '2');
    await user.type(screen.getByLabelText(/Hugging Face Access Token/i), 'hf_radiance_tok');
    await user.click(screen.getByRole('button', { name: /Advanced Radiance/i }));
    await user.type(screen.getByLabelText(/^Max Model Length/i), '32768');
    await user.selectOptions(screen.getByLabelText(/KV Cache/i), 'i8');
    await user.type(screen.getByLabelText(/Max Concurrent Sequences/i), '8');
    await user.click(screen.getByRole('button', { name: /^Next/ }));
    await user.click(screen.getByRole('button', { name: /Initiate Deployment/ }));
    expect(onDeploy.mock.calls[0]![0]).toMatchObject({
      appType: 'radiance', clusterId: 'radeon', radianceModel: QWEN, radianceFile: 'qwen3.8-27b-iq4r-v4.rad', radianceGpuCount: 2,
      radianceHfToken: 'hf_radiance_tok', radianceMaxModelLen: 32768, radianceKvCacheDtype: 'i8', radianceMaxNumSeqs: 8,
    });
  });

  it('picks the one .rad file a model has, and drops the file picked for another model', async () => {
    const { user, onDeploy } = setup(radeon);
    await walkToModels(user);
    await user.click(screen.getByRole('button', { name: /qwen3\.8-27b-iqr-v4/ }));
    await user.click(screen.getByRole('button', { name: /qwen3\.8-27b-iq2r-v4\.rad/ }));
    await user.click(screen.getByRole('button', { name: /radiance-qwen-image-2\.1-fp8/ }));
    expect(screen.getByText(/Selected: .*qwen-image-2\.1-fp8\.rad/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Next/ }));
    await user.click(screen.getByRole('button', { name: /^Next/ }));
    await user.click(screen.getByRole('button', { name: /Initiate Deployment/ }));
    expect(onDeploy.mock.calls[0]![0]).toMatchObject({ radianceModel: IMAGE, radianceFile: 'qwen-image-2.1-fp8.rad' });
  });

  it('says a model\'s .rad files could not be listed, with why, offering no file and never naming one it serves', async () => {
    const refetch = vi.fn(async () => undefined);
    useRadFiles.mockReturnValue({ data: undefined, isFetching: false, isError: true, error: new Error('Hugging Face answered 503'), refetch } as unknown as ReturnType<typeof modelsApi.useRadFiles>);
    const { user } = setup(radeon);
    await walkToModels(user);
    await user.click(screen.getByRole('button', { name: /qwen3\.8-27b-iqr-v4/ }));
    const said = 'Koala could not list this model\'s .rad files on Hugging Face: Hugging Face answered 503';
    const alertOf = () => screen.getByText(said).closest<HTMLElement>('[role="alert"]')!;
    expect(alertOf()).not.toBeNull();
    expect(screen.queryByRole('button', { name: /\.rad/ })).toBeNull();
    await user.click(within(alertOf()).getByRole('button', { name: 'Try again' }));
    expect(refetch).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: /^Next/ }));
    expect(screen.getByLabelText(/^GPU Count/)).toBeInTheDocument();
    expect(alertOf()).not.toBeNull();
    await user.click(within(alertOf()).getByRole('button', { name: 'Try again' }));
    expect(refetch).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/^Serves /)).toBeNull();
    expect(screen.getByRole('button', { name: /^Next/ })).toBeDisabled();
  });

  it('offers no context length for a model that does not chat, saying why', async () => {
    useDeployPlan.mockReturnValue({ data: { context: { fits: true, noContext: true, reason: 'The model fits: on 2 × AMD Radeon AI PRO R9700 leave 39.7 GiB. It does text-to-image, not chat, so it has no context to plan.' } }, error: null } as unknown as ReturnType<typeof deploymentsApi.useDeployPlan>);
    const { user } = setup(radeon);
    await walkToModels(user);
    await user.click(screen.getByRole('button', { name: /radiance-qwen-image-2\.1-fp8/ }));
    await user.click(screen.getByRole('button', { name: /^Next/ }));
    expect(screen.getByText(/It does text-to-image, not chat, so it has no context to plan\./)).toBeInTheDocument();
    expect(screen.queryByText(/Context: up to/)).toBeNull();
    await user.click(screen.getByRole('button', { name: /Advanced Radiance/i }));
    expect(screen.queryByLabelText(/^Max Model Length/i)).toBeNull();
    expect(screen.getByRole('button', { name: /^Next/ })).toBeEnabled();
  });
});

describe('vLLM\'s tool calling, which every Koala chat uses', () => {
  const rig: Cluster[] = [{ id: 'rig', name: 'rig', machineId: 'rig', status: 'healthy', gpus: [{ vendor: 'nvidia', model: 'RTX 3090', memoryMiB: 24576, count: 1, runtime: true }] }];

  async function walkToModel(user: ReturnType<typeof userEvent.setup>, model: string) {
    choose('vllm');
    for (let step = 0; step < 3; step++) await user.click(screen.getByRole('button', { name: /^Next/ }));
    await user.type(screen.getByLabelText(/^HuggingFace Model ID/), model);
  }

  it('is on by default, shows the parser Koala resolved and which source decided it, and lets the person trigger Look again', async () => {
    const lookAgain = vi.fn();
    vi.mocked(modelsApi.useToolCallParserPick).mockImplementation((model: string) => ({
      data: model === 'Qwen/Qwen3-8B'
        ? {
            parser: 'hermes',
            source: 'card',
            sourceLabel: 'from the model\'s card',
            image: 'vllm/vllm-openai:v0.32.0',
            hfRevision: 'abc1234',
            checkedAt: '2026-12-16T15:00:00.000Z',
            cached: true,
            availableParsers: [{ parser: 'hermes', label: 'Hermes, Qwen 2.5, QwQ, Qwen 3' }, { parser: 'mistral', label: 'Mistral' }],
          }
        : undefined,
      isFetching: false,
      error: null,
      lookAgain,
      refreshing: false,
    }) as unknown as ReturnType<typeof modelsApi.useToolCallParserPick>);

    const { user, onDeploy } = setup(rig);
    await walkToModel(user, 'Qwen/Qwen3-8B');
    expect(screen.getByLabelText(/^Serve tool calling/)).toBeChecked();
    expect(screen.getByRole('option', { name: 'Chosen from the model\'s card: hermes' })).toBeInTheDocument();
    expect(screen.getByText(/Parser: hermes — from the model's card/)).toBeInTheDocument();
    expect(vi.mocked(modelsApi.useToolCallParserPick)).toHaveBeenLastCalledWith('Qwen/Qwen3-8B', '', true, { appType: 'vllm', vendor: 'nvidia' });
    const parserOptions = Array.from((screen.getByLabelText(/^Tool Call Parser/) as HTMLSelectElement).options, (opt) => opt.value).filter(Boolean);
    expect(parserOptions).toEqual(['hermes', 'mistral']);
    await user.click(screen.getByRole('button', { name: /Look again/i }));
    expect(lookAgain).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: /^Next/ }));
    await user.click(screen.getByRole('button', { name: /Initiate Deployment/ }));
    expect(onDeploy.mock.calls[0]![0]).toMatchObject({ vllmToolCallingEnabled: true });
    expect(onDeploy.mock.calls[0]![0]).not.toHaveProperty('vllmToolCallParser');
  });

  it('asks the person to pick a parser for a model it does not know, shows "you picked" once chosen, and goes no further until they do', async () => {
    const { user, onDeploy } = setup(rig);
    await walkToModel(user, 'someone/their-own-model');
    expect(screen.getByText('someone/their-own-model\'s chat template has no tool call format Koala knows: pick a parser, or turn tool calling off')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Next/ })).toBeDisabled();
    await user.selectOptions(screen.getByLabelText(/^Tool Call Parser/), 'mistral');
    expect(screen.getByText(/Parser: mistral — you picked/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Next/ }));
    await user.click(screen.getByRole('button', { name: /Initiate Deployment/ }));
    expect(onDeploy.mock.calls[0]![0]).toMatchObject({ vllmToolCallingEnabled: true, vllmToolCallParser: 'mistral' });
  });

  it('can be turned off, saying Koala\'s chats cannot run on it then', async () => {
    const { user, onDeploy } = setup(rig);
    await walkToModel(user, 'someone/their-own-model');
    await user.click(screen.getByLabelText(/^Serve tool calling/));
    expect(screen.getByText('Without tool calling, Koala\'s chats cannot run on this model.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Next/ }));
    await user.click(screen.getByRole('button', { name: /Initiate Deployment/ }));
    const payload = onDeploy.mock.calls[0]![0] as Record<string, unknown>;
    expect(payload).toMatchObject({ vllmToolCallingEnabled: false });
    expect(payload).not.toHaveProperty('vllmToolCallParser');
  });
});

describe('the model a model server serves', () => {
  it.each([['vllm', 'vLLM'], ['tabbyapi', 'TabbyAPI']])('goes no further than the model step until a model is named, saying so (%s)', async (appType, label) => {
    const { user, onDeploy } = setup();
    choose(appType);
    for (let step = 0; step < 3; step++) await user.click(screen.getByRole('button', { name: /^Next/ }));
    await user.clear(screen.getByLabelText(/^HuggingFace Model ID/));
    await user.type(screen.getByLabelText(/^HuggingFace Model ID/), '   ');
    expect(screen.getByText(`Name the model ${label} serves to go on.`)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Next/ })).toBeDisabled();
    await user.clear(screen.getByLabelText(/^HuggingFace Model ID/));
    await user.type(screen.getByLabelText(/^HuggingFace Model ID/), 'Qwen/Qwen2.5-0.5B-Instruct');
    expect(screen.queryByText(`Name the model ${label} serves to go on.`)).toBeNull();
    await user.click(screen.getByRole('button', { name: /^Next/ }));
    await user.click(screen.getByRole('button', { name: /Initiate Deployment/ }));
    expect(onDeploy).toHaveBeenCalledTimes(1);
  });
});

describe('vLLM\'s tool calling while Koala reads the model\'s chat template', () => {
  it('goes no further until it is read, and says why when it cannot be', async () => {
    const rig: Cluster[] = [{ id: 'rig', name: 'rig', machineId: 'rig', status: 'healthy', gpus: [{ vendor: 'nvidia', model: 'RTX 3090', memoryMiB: 24576, count: 1, runtime: true }] }];
    vi.mocked(modelsApi.useToolCallParserPick).mockImplementation((model: string) => ({ data: undefined, isFetching: model === 'a/reading', error: model === 'a/down' ? new Error('Hugging Face did not answer for a/down\'s chat template: it answered 503') : null }) as unknown as ReturnType<typeof modelsApi.useToolCallParserPick>);
    const { user } = setup(rig);
    choose('vllm');
    for (let step = 0; step < 3; step++) await user.click(screen.getByRole('button', { name: /^Next/ }));
    await user.type(screen.getByLabelText(/^HuggingFace Model ID/), 'a/reading');
    expect(screen.getByText('Koala is checking a/reading\'s card and chat template to choose its parser')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Next/ })).toBeDisabled();
    await user.clear(screen.getByLabelText(/^HuggingFace Model ID/));
    await user.type(screen.getByLabelText(/^HuggingFace Model ID/), 'a/down');
    expect(screen.getByText('Hugging Face did not answer for a/down\'s chat template: it answered 503')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Next/ })).toBeDisabled();
  });
});

describe('a model whose size cannot be read', () => {
  it.each(['vllm', 'tabbyapi'])('says so as a problem, with the reason, and never that deploying will work anyway (%s)', async (appType) => {
    const refetch = vi.fn(async () => undefined);
    vi.mocked(modelsApi.useHfModelSize).mockReturnValue({ data: undefined, isFetching: false, isError: true, error: new Error('Hugging Face answered 404 for Qwen/Nope'), refetch } as unknown as ReturnType<typeof modelsApi.useHfModelSize>);
    const { user } = setup();
    choose(appType);
    for (let step = 0; step < 3; step++) await user.click(screen.getByRole('button', { name: /^Next/ }));
    expect(screen.getByText('Koala could not read this model\'s size from Hugging Face: Hugging Face answered 404 for Qwen/Nope. How much it downloads and how much GPU memory it needs are not known; check the model ID.')).toBeInTheDocument();
    expect(screen.queryByText(/will still work/)).toBeNull();
    const notice = screen.getByText(/^Koala could not read this model's size/).closest<HTMLElement>('[role="alert"]')!;
    await user.click(within(notice).getByRole('button', { name: 'Try again' }));
    expect(refetch).toHaveBeenCalled();
  });
});

describe('the context the wizard offers a model', () => {
  const REASON = '99k tokens of context fit: on 1 × RTX 3090 with 24.0 GiB, vLLM may use 21.6 GiB (90%), and 4.0 GiB of weights and the 4.0 GiB vLLM keeps for itself leave 13.6 GiB for its 16-bit cache, 112 KiB a token.';
  const planRefetch = vi.fn(async () => undefined);
  const planned = (plan: deploymentsApi.DeployPlan | undefined, failure?: Error) =>
    vi.mocked(deploymentsApi.useDeployPlan).mockReturnValue({ data: plan, isFetching: false, isError: failure !== undefined, error: failure ?? null, refetch: planRefetch } as unknown as ReturnType<typeof deploymentsApi.useDeployPlan>);

  const typingStops = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(DEBOUNCE_MS); }); };
  const withTypingTimed = () => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true }); };
  afterEach(() => { vi.useRealTimers(); });

  const toModelStep = async (appType: string) => {
    const { user } = setup();
    choose(appType);
    for (let step = 0; step < 3; step++) await user.click(screen.getByRole('button', { name: /^Next/ }));
    return user;
  };

  it.each([['vllm', /^Max Model Length/], ['tabbyapi', /^Max Sequence Length/]])('shows the most that fits on the machine as the default and the limit, with why (%s)', async (appType, field) => {
    planned({ context: { fits: true, maxContext: 101376, reason: REASON } });
    const user = await toModelStep(appType);
    expect(screen.getByText('Context: up to 101376 tokens, planned for this machine')).toBeInTheDocument();
    expect(screen.getByText(REASON)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Advanced/ }));
    const input = screen.getByLabelText(field);
    expect(input).toHaveAttribute('placeholder', '101376, the most that fits');
    expect(input).toHaveAttribute('max', '101376');
  });

  it('asks the plan for what the wizard would deploy, once a model is named and the typing stops', async () => {
    withTypingTimed();
    planned(undefined);
    const user = await toModelStep('vllm');
    await typingStops();
    expect(vi.mocked(deploymentsApi.useDeployPlan)).toHaveBeenLastCalledWith(expect.anything(), false);
    await user.type(screen.getByLabelText(/^HuggingFace Model ID/), 'Qwen/Qwen2.5-0.5B-Instruct');
    expect(vi.mocked(deploymentsApi.useDeployPlan)).toHaveBeenLastCalledWith(expect.anything(), false);
    await typingStops();
    expect(vi.mocked(deploymentsApi.useDeployPlan)).toHaveBeenLastCalledWith(expect.objectContaining({ appType: 'vllm', clusterId: 'gpu1', vllmModel: 'Qwen/Qwen2.5-0.5B-Instruct' }), true);
  });

  it('says a model that cannot fit does not fit, with why, and lets nothing go on', async () => {
    planned({ context: { fits: false, reason: 'The model does not fit: on 1 × RTX 3090 with 24.0 GiB, vLLM may use 21.6 GiB (90%), and 40.0 GiB of weights and the 4.0 GiB vLLM keeps for itself need 44.0 GiB. Pick a smaller quantisation of the model, or more GPUs.' } });
    await toModelStep('vllm');
    expect(screen.getByText(/^The model does not fit: on 1 × RTX 3090 with 24\.0 GiB/)).toHaveAttribute('role', 'alert');
    expect(screen.getByRole('button', { name: /^Next/ })).toBeDisabled();
  });

  it('says the plan could not be made, with why, and never offers a guess', async () => {
    planned(undefined, new Error('Hugging Face isn\'t answering since 12:00: connect ECONNREFUSED'));
    await toModelStep('tabbyapi');
    expect(screen.getByText('Koala could not plan the context that fits: Hugging Face isn\'t answering since 12:00: connect ECONNREFUSED')).toBeInTheDocument();
    expect(screen.queryByText(/Context: up to/)).toBeNull();
    const notice = screen.getByText(/^Koala could not plan the context that fits/).closest<HTMLElement>('[role="alert"]')!;
    await userEvent.click(within(notice).getByRole('button', { name: 'Try again' }));
    expect(planRefetch).toHaveBeenCalled();
  });

  it.each([['vllm', /^Max Model Length/, 'vllmMaxModelLen'], ['tabbyapi', /^Max Sequence Length/, 'tabbyMaxSeqLen']])('deploys the context the person types, still planning the most that fits (%s)', async (appType, field, key) => {
    planned({ context: { fits: true, maxContext: 101376, reason: REASON } });
    const { user, onDeploy } = setup([{ id: 'rig', name: 'rig', machineId: 'rig', status: 'healthy', gpus: [{ vendor: 'nvidia', model: 'RTX 3090', memoryMiB: 24576, count: 1, runtime: true }] }]);
    choose(appType);
    for (let step = 0; step < 3; step++) await user.click(screen.getByRole('button', { name: /^Next/ }));
    await user.type(screen.getAllByLabelText(/^HuggingFace Model ID/)[0]!, 'Qwen/Qwen2.5-0.5B-Instruct');
    await user.click(screen.getByRole('button', { name: /Advanced/ }));
    await user.type(screen.getByLabelText(field), '8192');
    expect(vi.mocked(deploymentsApi.useDeployPlan).mock.lastCall?.[0]).not.toHaveProperty(key);
    expect(screen.getByRole('button', { name: /^Next/ })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: /^Next/ }));
    await user.click(screen.getByRole('button', { name: /Initiate Deployment/ }));
    expect(onDeploy.mock.calls[0]![0]).toMatchObject({ appType, [key]: 8192 });
  });

  it('stops planning once the person goes back from the model step', async () => {
    withTypingTimed();
    planned(undefined);
    const user = await toModelStep('vllm');
    await user.type(screen.getByLabelText(/^HuggingFace Model ID/), 'Qwen/Qwen2.5-0.5B-Instruct');
    await typingStops();
    expect(vi.mocked(deploymentsApi.useDeployPlan)).toHaveBeenLastCalledWith(expect.objectContaining({ appType: 'vllm' }), true);
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.queryByText(/Advanced vLLM Arguments/)).toBeNull();
    expect(vi.mocked(deploymentsApi.useDeployPlan)).toHaveBeenLastCalledWith(expect.objectContaining({ appType: 'vllm' }), false);
  });

  it('plans TabbyAPI with the cache picked, the 16-bit one included', async () => {
    withTypingTimed();
    planned(undefined);
    const user = await toModelStep('tabbyapi');
    await typingStops();
    expect(vi.mocked(deploymentsApi.useDeployPlan)).toHaveBeenLastCalledWith(expect.objectContaining({ tabbyCacheMode: 'Q8' }), true);
    await user.click(screen.getByRole('button', { name: /Advanced/ }));
    await user.selectOptions(screen.getByLabelText(/^Cache Mode/), 'FP16');
    await typingStops();
    expect(vi.mocked(deploymentsApi.useDeployPlan)).toHaveBeenLastCalledWith(expect.objectContaining({ tabbyCacheMode: 'FP16' }), true);
  });
});

describe('the image an app with a pinned build is offered', () => {
  it('says Odoo runs the build Koala pins, offers no image to pick, and sends none', async () => {
    const { user, onDeploy } = setup([{ id: 'c1', name: 'dev', machineId: 'dev', status: 'healthy' }]);
    choose('odoo');
    await user.selectOptions(screen.getByRole('combobox', { name: /cluster/i }), 'c1');
    for (let step = 0; step < 2; step++) await user.click(screen.getByRole('button', { name: /^Next/ }));
    expect(screen.getByText('Runs Odoo 20.0, the build Koala pins.')).toBeInTheDocument();
    expect(screen.queryByLabelText(/Docker Repository/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Next/ }));
    expect(screen.queryByText('Component: Database')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Initiate Deployment/ }));
    const payload = onDeploy.mock.calls[0]![0] as Record<string, unknown>;
    expect(payload).toMatchObject({ appType: 'odoo', clusterId: 'c1', strategy: 'native' });
    for (const field of ['odooRepo', 'odooTag', 'pgRepo', 'pgTag']) expect(payload).not.toHaveProperty(field);
  });
});

describe('the image an app without a pinned build is offered', () => {
  const tagsOf = (tags: string[]) => ({ data: { ...modelsApiEmptyPage, tags, total: tags.length }, isLoading: false, isFetching: false }) as unknown as ReturnType<typeof modelsApi.useImageTags>;
  beforeEach(() => { vi.mocked(modelsApi.useImageTags).mockImplementation((repo: string) => tagsOf(repo === 'bitnamilegacy/wordpress-nginx' ? ['6.5.3', '6.4.1'] : [])); });
  afterEach(() => { vi.mocked(modelsApi.useImageTags).mockImplementation(() => tagsOf([])); });

  it('deploys the repository typed and the tag picked from those it lists', async () => {
    const { user, onDeploy } = setup();
    choose('wordpress');
    await user.selectOptions(screen.getByLabelText(/target cluster/i), 'c1');
    while (!screen.queryByLabelText(/Docker Repository/)) await user.click(screen.getByRole('button', { name: /^Next/ }));
    await user.clear(screen.getByLabelText(/Docker Repository/));
    await user.type(screen.getByLabelText(/Docker Repository/), 'bitnamilegacy/wordpress-nginx');
    await user.click(screen.getByRole('button', { name: '6.4.1' }));
    while (!screen.queryByRole('button', { name: /Initiate Deployment/ })) await user.click(screen.getByRole('button', { name: /^Next/ }));
    await user.click(screen.getByRole('button', { name: /Initiate Deployment/ }));
    expect(onDeploy.mock.calls[0]![0]).toMatchObject({ appType: 'wordpress', odooRepo: 'bitnamilegacy/wordpress-nginx', odooTag: '6.4.1' });
  });
});

describe('what the person sets before deploying', () => {
  const goesTo = async (user: ReturnType<typeof userEvent.setup>, there: () => HTMLElement | null) => {
    while (!there()) await user.click(screen.getByRole('button', { name: /^Next/ }));
  };
  const deploysAs = async (user: ReturnType<typeof userEvent.setup>, onDeploy: ReturnType<typeof vi.fn>) => {
    await goesTo(user, () => screen.queryByRole('button', { name: /Initiate Deployment/ }));
    await user.click(screen.getByRole('button', { name: /Initiate Deployment/ }));
    return onDeploy.mock.calls[0]![0] as Record<string, unknown>;
  };
  const retypes = async (user: ReturnType<typeof userEvent.setup>, label: RegExp, value: string) => {
    await user.clear(screen.getByLabelText(label));
    await user.type(screen.getByLabelText(label), value);
  };

  it('installs WordPress the way picked, with that way\'s own images, under the name typed', async () => {
    const { user, onDeploy } = setup();
    choose('wordpress');
    await retypes(user, /^Instance Name/, 'shop');
    await user.selectOptions(screen.getByLabelText(/target cluster/i), 'c1');
    await user.click(screen.getByRole('button', { name: /^Next/ }));
    await user.click(screen.getByRole('button', { name: /^Native K8s/ }));
    await user.click(screen.getByRole('button', { name: /^Next/ }));
    expect(screen.getByLabelText(/Docker Repository/)).toHaveValue('library/wordpress');
    await user.click(screen.getByRole('button', { name: /Back$/ }));
    await user.click(screen.getByRole('button', { name: /^Helm Chart/ }));
    expect(await deploysAs(user, onDeploy)).toMatchObject({
      name: 'shop', strategy: 'helm', odooRepo: 'bitnamilegacy/wordpress', odooTag: 'latest', pgRepo: 'bitnamilegacy/mariadb', pgTag: 'latest',
    });
  });

  it('offers no way to install an app that has only the other', async () => {
    const { user } = setup();
    choose('odoo');
    await user.selectOptions(screen.getByLabelText(/target cluster/i), 'c1');
    await user.click(screen.getByRole('button', { name: /^Next/ }));
    expect(screen.getByRole('button', { name: /^Helm Chart/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /^Native K8s/ })).toBeEnabled();
  });

  it('deploys the database repository typed and the tag picked for it, leaving the app\'s own image', async () => {
    const page = { ...modelsApiEmptyPage, tags: ['11.4', '10.11'], total: 2 };
    vi.mocked(modelsApi.useImageTags).mockReturnValue({ data: page, isLoading: false, isFetching: false } as never);
    const { user, onDeploy } = setup();
    choose('wordpress');
    await user.selectOptions(screen.getByLabelText(/target cluster/i), 'c1');
    await goesTo(user, () => screen.queryByText('Component: Database'));
    await retypes(user, /Docker Repository/, 'me/mariadb');
    expect(vi.mocked(modelsApi.useImageTags).mock.lastCall?.[0]).toBe('me/mariadb');
    await user.click(screen.getByRole('button', { name: '10.11' }));
    expect(await deploysAs(user, onDeploy)).toMatchObject({ pgRepo: 'me/mariadb', pgTag: '10.11', odooRepo: 'library/wordpress' });
  });

  it('searches Hugging Face for the words typed', async () => {
    const { user } = setup();
    await walkToModelStep(user, 'vllm');
    await user.type(screen.getByLabelText('Search Hugging Face Models'), 'mistral');
    expect(vi.mocked(modelsApi.useModelSearch)).toHaveBeenLastCalledWith('vllm', 'mistral', true);
  });

  it('passes vLLM every argument set under Advanced', async () => {
    const both: Cluster = { id: 'both', name: 'both', machineId: 'both', status: 'healthy', gpus: ['nvidia', 'amd'].map((vendor) => ({ vendor: vendor as 'nvidia' | 'amd', model: vendor, memoryMiB: 24576, count: 1, runtime: true })) };
    const { user, onDeploy } = setup([both]);
    choose('vllm');
    await goesTo(user, () => screen.queryByLabelText(/^HuggingFace Model ID/));
    await retypes(user, /^HuggingFace Model ID/, 'Qwen/Qwen2.5-0.5B-Instruct');
    await user.selectOptions(screen.getByLabelText(/^GPU Vendor/), 'amd');
    await user.click(screen.getByRole('button', { name: /Advanced vLLM/ }));
    await user.type(screen.getByLabelText(/^GPU Memory Utilization/), '0.8');
    await user.type(screen.getByLabelText(/^Served Model Name/), 'house');
    await user.type(screen.getByLabelText(/^Max Concurrent Sequences/), '64');
    await user.selectOptions(screen.getByLabelText(/^Data Type/), 'bfloat16');
    await user.click(screen.getByLabelText('Enable Prefix Caching'));
    await user.type(screen.getByLabelText('Additional Arguments'), '--swap-space 4');
    expect(await deploysAs(user, onDeploy)).toMatchObject({
      vllmGpuVendor: 'amd', vllmGpuMemUtil: 0.8, vllmServedModelName: 'house', vllmMaxNumSeqs: 64, vllmDtype: 'bfloat16', vllmEnablePrefixCaching: true, vllmExtraArgs: '--swap-space 4',
    });
  });

  it('passes TabbyAPI every argument set under Advanced', async () => {
    vi.mocked(modelsApi.useTabbyImageTags).mockReturnValue({ options: [{ tag: '', cached: false, label: 'the build Koala pins' }, { tag: 'nightly', cached: true, label: 'nightly' }], loading: false });
    const two: Cluster = { id: 'two', name: 'two', machineId: 'two', status: 'healthy', gpus: [{ vendor: 'nvidia', model: 'RTX 3090', memoryMiB: 24576, count: 2, runtime: true }] };
    const { user, onDeploy } = setup([two]);
    choose('tabbyapi');
    await goesTo(user, () => screen.queryByLabelText(/^Revision/));
    await retypes(user, /^Revision/, '6.0bpw');
    await user.selectOptions(screen.getByLabelText(/^GPU Count/), '1');
    await user.click(screen.getByRole('button', { name: /Advanced TabbyAPI/ }));
    await user.selectOptions(screen.getByLabelText('Cache Mode'), 'Q4');
    await user.type(screen.getByLabelText('Max Concurrent Generations'), '4');
    await user.selectOptions(screen.getByLabelText('Image Variant'), 'nightly');
    await user.click(screen.getByLabelText('Reasoning Model'));
    await user.click(screen.getByLabelText('Allow Inline Model Loading'));
    await user.click(screen.getByLabelText('Require API Key'));
    await user.type(screen.getByLabelText('Memory Limit (RAM)'), '48G');
    await user.type(screen.getByLabelText('Shared Memory (/dev/shm)'), '8Gi');
    await retypes(user, /^CPU Limit/, '6');
    await user.type(screen.getByLabelText(/^Additional Config/), 'TABBY_MODEL_CHUNK_SIZE=4096');
    expect(await deploysAs(user, onDeploy)).toMatchObject({
      tabbyRevision: '6.0bpw', tabbyGpuCount: 1, tabbyCacheMode: 'Q4', tabbyMaxBatchSize: 4, tabbyImageTag: 'nightly', tabbyReasoning: false, tabbyInlineModelLoading: true, tabbyDisableAuth: false,
      tabbyMemoryLimit: '48G', tabbyShmSize: '8Gi', tabbyCpuLimit: '6', tabbyExtraEnv: 'TABBY_MODEL_CHUNK_SIZE=4096',
    });
  });

  it('downloads the TabbyAPI quantization picked among the model\'s branches', async () => {
    vi.mocked(modelsApi.useHfBranches).mockReturnValue({ data: ['4.0bpw', '6.0bpw'], isFetching: false } as never);
    const { user, onDeploy } = setup();
    await walkToModelStep(user, 'tabbyapi');
    await user.click(screen.getByRole('button', { name: '6.0bpw' }));
    expect(await deploysAs(user, onDeploy)).toMatchObject({ tabbyRevision: '6.0bpw' });
  });

  it('takes a TabbyAPI image typed by hand when the ones there are could not be listed', async () => {
    vi.mocked(modelsApi.useTabbyImageTags).mockReturnValue({ options: [], loading: false, unread: 'ghcr.io did not answer' });
    const { user, onDeploy } = setup();
    choose('tabbyapi');
    await goesTo(user, () => screen.queryByRole('button', { name: /Advanced TabbyAPI/ }));
    await user.click(screen.getByRole('button', { name: /Advanced TabbyAPI/ }));
    expect(screen.getByText('ghcr.io did not answer')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Tag'), 'v3');
    expect(await deploysAs(user, onDeploy)).toMatchObject({ tabbyImageTag: 'v3' });
  });

  it('gives Open WebUI the search engine picked with its key, or no search at all', async () => {
    const { user, onDeploy } = setup();
    choose('openwebui');
    await user.selectOptions(screen.getByLabelText(/target cluster/i), 'c1');
    await goesTo(user, () => screen.queryByRole('switch', { name: 'Web Search' }));
    const search = () => screen.getByRole('switch', { name: 'Web Search' });
    expect(search()).toBeChecked();
    await user.click(search());
    expect(search()).not.toBeChecked();
    expect(screen.queryByLabelText('Search Engine')).toBeNull();
    await user.click(search());
    expect(screen.queryByLabelText('API Key')).toBeNull();
    await user.selectOptions(screen.getByLabelText('Search Engine'), 'brave');
    await user.type(screen.getByLabelText('API Key'), 'brave-key');
    expect(await deploysAs(user, onDeploy)).toMatchObject({ webuiEnableWebSearch: true, webuiWebSearchEngine: 'brave', webuiWebSearchApiKey: 'brave-key' });
  });
});

describe('picking a model server backend for Open WebUI and Hermes', () => {
  const existing: Deployment[] = [
    { id: 'rad-1', name: 'radeon-chat', appType: 'radiance', clusterId: 'gpu1', status: 'running', radianceModel: 'Qwen/Qwen3-32B' },
    { id: 'vllm-stopped', name: 'old-vllm', appType: 'vllm', clusterId: 'gpu1', status: 'failed', vllmModel: 'org/stopped' },
    { id: 'tabby-other', name: 'other-box', appType: 'tabbyapi', clusterId: 'c1', status: 'running', tabbyModel: 'org/other' },
    { id: 'odoo-1', name: 'erp', appType: 'odoo', clusterId: 'gpu1', status: 'running' },
  ];

  it.each([
    ['openwebui', 'openWebuiTargetId'],
    ['hermes', 'hermesTargetId'],
  ] as const)('offers only running same-cluster model servers and sends the picked backend (%s)', async (appType, field) => {
    const { user, onDeploy } = setup(clusters, existing);
    await walkToModelStep(user, appType);

    const picker = screen.getByLabelText(/LLM Backend/i) as HTMLSelectElement;
    const values = Array.from(picker.options, (option) => option.value).filter(Boolean);
    expect(values).toEqual(['rad-1']);
    await user.selectOptions(picker, 'rad-1');
    await user.click(screen.getByRole('button', { name: /^Next/ }));
    await user.click(screen.getByRole('button', { name: /Initiate Deployment/ }));
    expect(onDeploy).toHaveBeenCalledTimes(1);
    expect(onDeploy.mock.calls[0]![0]).toMatchObject({ appType, clusterId: 'gpu1', [field]: 'rad-1' });
  });

  it('tells the person when running model servers are only on another cluster', async () => {
    const { user } = setup(clusters, [{ id: 'rad-1', name: 'radeon-chat', appType: 'radiance', clusterId: 'gpu1', status: 'running', radianceModel: 'Qwen/Qwen3-32B' }]);
    choose('openwebui');
    await user.selectOptions(screen.getByLabelText(/target cluster/i), 'c1');
    await user.click(screen.getByRole('button', { name: /^Next/ }));
    await user.click(screen.getByRole('button', { name: /^Next/ }));
    expect(screen.getByText(/are on a different cluster/i)).toBeInTheDocument();
  });
});

describe('what the wizard offers when Koala cannot read it', () => {
  const failure = new Error('Request failed with status code 500');
  const unreadQuery = (refetch: () => Promise<unknown>) => ({ data: undefined, isFetching: false, isLoading: false, isError: true, error: failure, refetch });
  const noticeSaying = async (what: string): Promise<HTMLElement> => {
    const said = await screen.findByText(`Koala could not read its ${what}: Request failed with status code 500`);
    return said.closest('[role="alert"]') as HTMLElement;
  };
  const walk = async (user: ReturnType<typeof userEvent.setup>, appType: string, steps: number) => {
    choose(appType);
    for (let step = 0; step < steps; step++) await user.click(screen.getByRole('button', { name: /^Next/ }));
  };

  it('says it could not read the app catalogue, with Try again, and goes no further without it', async () => {
    const refetch = vi.fn(() => Promise.resolve());
    vi.mocked(deploymentsApi.useAppCatalogue).mockReturnValue(unreadQuery(refetch) as unknown as ReturnType<typeof deploymentsApi.useAppCatalogue>);
    const { user } = setup();
    const notice = await noticeSaying('app catalogue');
    expect(screen.queryByRole('button', { name: /^Next/ })).toBeNull();
    expect(screen.queryByLabelText(/target cluster/i)).toBeNull();
    await user.click(within(notice).getByRole('button', { name: 'Try again' }));
    expect(refetch).toHaveBeenCalled();
  });

  it('says it could not search Hugging Face rather than that nothing matches', async () => {
    const refetch = vi.fn(() => Promise.resolve());
    vi.mocked(modelsApi.useModelSearch).mockReturnValue(unreadQuery(refetch) as unknown as ReturnType<typeof modelsApi.useModelSearch>);
    const { user } = setup();
    await walk(user, 'vllm', 2);
    const notice = await noticeSaying('Hugging Face search');
    expect(screen.queryByText(/No matches/)).toBeNull();
    await user.click(within(notice).getByRole('button', { name: 'Try again' }));
    expect(refetch).toHaveBeenCalled();
  });

  it('keeps a TabbyAPI model a machine holds from no named branch on none, so it is not downloaded again as another variant, and picks the first branch for any other', async () => {
    const branches: Record<string, string[]> = { 'turboderp/qwen': ['6.0bpw', 'main'], 'turboderp/other': ['4.0bpw'] };
    vi.mocked(modelsApi.useHfBranches).mockImplementation((repo) => ({ data: branches[repo], isFetching: false }) as unknown as ReturnType<typeof modelsApi.useHfBranches>);
    vi.mocked(modelsApi.useModelSearch).mockReturnValue({ data: [{ id: 'turboderp/other', downloads: 1 }], isFetching: false } as unknown as ReturnType<typeof modelsApi.useModelSearch>);
    const { user } = setup(clusters, [], { appType: 'tabbyapi', clusterId: 'gpu1', tabbyModel: 'turboderp/qwen', tabbyRevision: '' });
    for (let step = 0; step < 2; step++) await user.click(screen.getByRole('button', { name: /^Next/ }));
    await user.click(screen.getByRole('button', { name: /^Next/ }));
    expect(screen.getByLabelText(/revision/i)).toHaveValue('');
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(screen.getByRole('button', { name: /turboderp\/other/ }));
    await user.click(screen.getByRole('button', { name: /^Next/ }));
    expect(screen.getByLabelText(/revision/i)).toHaveValue('4.0bpw');
  });

  it('says it could not read a TabbyAPI model\'s quantization branches rather than that it has none', async () => {
    const refetch = vi.fn(() => Promise.resolve());
    vi.mocked(modelsApi.useModelSearch).mockReturnValue({ data: [{ id: 'turboderp/Qwen3-27B-exl3', downloads: 1 }], isFetching: false } as unknown as ReturnType<typeof modelsApi.useModelSearch>);
    vi.mocked(modelsApi.useHfBranches).mockReturnValue(unreadQuery(refetch) as unknown as ReturnType<typeof modelsApi.useHfBranches>);
    const { user } = setup();
    await walk(user, 'tabbyapi', 2);
    await user.click(screen.getByRole('button', { name: /Qwen3-27B-exl3/ }));
    const notice = await noticeSaying('quantization branches');
    expect(screen.queryByText(/No branches found/)).toBeNull();
    await user.click(within(notice).getByRole('button', { name: 'Try again' }));
    expect(refetch).toHaveBeenCalled();
  });

  it.each(['vllm', 'tabbyapi', 'radiance'])('says it could not read the saved credentials rather than that no Hugging Face token is saved (%s)', async (appType) => {
    vi.mocked(credentialsApi.listProviders).mockRejectedValueOnce(failure).mockResolvedValue([{ provider: 'huggingface', configured: true }] as Awaited<ReturnType<typeof credentialsApi.listProviders>>);
    const { user } = setup();
    await walk(user, appType, 3);
    const notice = await noticeSaying('saved credentials');
    expect(screen.queryByText(/Required for gated models/)).toBeNull();
    await user.click(within(notice).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/Account Token Saved/)).toBeInTheDocument();
  });

  it('says it could not read TabbyAPI\'s tool call formats rather than offering only none', async () => {
    const refetch = vi.fn(() => Promise.resolve());
    vi.mocked(modelsApi.useToolCallParsers).mockReturnValue(unreadQuery(refetch) as unknown as ReturnType<typeof modelsApi.useToolCallParsers>);
    const { user } = setup();
    await walk(user, 'tabbyapi', 3);
    await user.click(screen.getByRole('button', { name: /Advanced/ }));
    const notice = await noticeSaying('tool call formats');
    expect(screen.queryByLabelText(/^Tool Call Format/)).toBeNull();
    await user.click(within(notice).getByRole('button', { name: 'Try again' }));
    expect(refetch).toHaveBeenCalled();
  });

  it('says it could not read which TabbyAPI images this machine holds, with Try again', async () => {
    const retry = vi.fn();
    vi.mocked(modelsApi.useTabbyImageTags).mockReturnValue({ options: [{ tag: '', cached: false, label: 'the build Koala pins' }], loading: false, cachedUnread: { what: 'TabbyAPI images on this machine', error: failure, retry } });
    const { user } = setup();
    await walk(user, 'tabbyapi', 3);
    await user.click(screen.getByRole('button', { name: /Advanced/ }));
    const notice = await noticeSaying('TabbyAPI images on this machine');
    await user.click(within(notice).getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalled();
  });
});
