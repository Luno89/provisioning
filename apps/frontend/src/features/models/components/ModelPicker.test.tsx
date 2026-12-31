import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ModelPicker } from './ModelPicker';
import * as credentialsApi from '../../infrastructure/api/credentials';
import * as clustersApi from '../../infrastructure/api/clusters';
import * as localAgentsApi from '../../machines/api';
import type { ModelProvider } from '../api';

vi.mock('../../infrastructure/api/credentials', async (orig) => ({
  ...(await orig<typeof credentialsApi>()),
  listLlmProviders: vi.fn(),
}));
vi.mock('../../machines/api', async (orig) => ({
  ...(await orig<typeof localAgentsApi>()),
  useLocalAgentDevices: vi.fn(),
}));
vi.mock('../../infrastructure/api/clusters', async (orig) => ({
  ...(await orig<typeof clustersApi>()),
  listClusters: vi.fn(),
}));

const listLlmProviders = vi.mocked(credentialsApi.listLlmProviders);
const listClusters = vi.mocked(clustersApi.listClusters);
const useLocalAgentDevices = vi.mocked(localAgentsApi.useLocalAgentDevices);

const priced = (p: number, c: number) => ({ pricing: { promptPerMTok: p, completionPerMTok: c } });

const gateway = (model: string, over: Partial<ModelProvider> = {}): ModelProvider =>
  ({ id: model, name: `OpenRouter · ${model}`, source: 'endpoint', sourceLabel: 'OpenRouter', model, ...over }) as ModelProvider;

const local = (): ModelProvider =>
  ({ id: 'dep-1', name: 'Tabbyapi-Production', source: 'deployment', kind: 'tabbyapi',
     model: 'turboderp/Qwen3.8-27B-exl3', clusterId: 'c1', contextTokens: 32_000 }) as ModelProvider;

const models = [
  local(),
  gateway('anthropic/claude-opus-5-fast', { contextTokens: 1_000_000, intelligence: 71, ...priced(10, 50) }),
  gateway('google/gemini', priced(1, 2)),
  gateway('vendor/quiet-freebie', priced(0, 0)),
];

const setup = (over: Partial<Parameters<typeof ModelPicker>[0]> = {}) => {
  const onSelect = vi.fn();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <ModelPicker models={models} selectedId={null} onSelect={onSelect} {...over} />
    </QueryClientProvider>,
  );
  return { onSelect };
};

beforeEach(() => {
  vi.clearAllMocks();
  listClusters.mockResolvedValue([{ id: 'c1', name: 'koala' }] as never);
  listLlmProviders.mockResolvedValue([
    { provider: 'openrouter', label: 'OpenRouter', modelCount: 425, hasKey: true },
    { provider: 'groq', label: 'Groq', modelCount: 0, hasKey: false },
  ] as never);
});

describe('a model that cannot run Koala\'s chats', () => {
  const toolless = (): ModelProvider => ({ ...local(), id: 'dep-2', name: 'Qwen-Plain', kind: 'vllm', model: 'Qwen/Qwen2.5-0.5B-Instruct', chatProblem: 'It is served without tool calling, which every Koala chat uses: turn tool calling on in its settings.' }) as ModelProvider;

  it('is shown with why, and cannot be picked', async () => {
    const { onSelect } = setup({ models: [toolless()] });
    expect(await screen.findByText('It is served without tool calling, which every Koala chat uses: turn tool calling on in its settings.')).toBeInTheDocument();
    const row = screen.getByRole('button', { name: /Qwen\/Qwen2.5-0.5B-Instruct · Qwen-Plain/ });
    expect(row).toBeDisabled();
    fireEvent.click(row);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('is picked with a click when it can, though it is the only one the person runs', async () => {
    const { onSelect } = setup({ models: [local()] });
    fireEvent.click(await screen.findByRole('button', { name: /Qwen3\.8-27B/ }));
    expect(onSelect).toHaveBeenCalledWith('dep-1');
  });

  it('is shown with why among the other models of its kind, and only the others can be picked', async () => {
    const { chatProblem: _served, ...withTools } = toolless();
    const usable: ModelProvider = { ...withTools, id: 'dep-3', name: 'Qwen-Tools' };
    const { onSelect } = setup({ models: [toolless(), usable] });
    fireEvent.click(await screen.findByLabelText('Expand vLLM'));
    expect(screen.getByText('It is served without tool calling, which every Koala chat uses: turn tool calling on in its settings.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Qwen-Plain/ }));
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Qwen-Tools/ }));
    expect(onSelect).toHaveBeenCalledWith('dep-3');
  });
});

describe('tiers', () => {
  it('puts what you control above what you have set up', async () => {
    setup();
    expect(await screen.findByText('Local')).toBeInTheDocument();
    expect(screen.getByText('Provisioned')).toBeInTheDocument();
  });

  it('shows a lone local model as one row naming its engine and cluster', async () => {
    setup();
    expect(await screen.findByText('turboderp/Qwen3.8-27B-exl3 · Tabbyapi-Production')).toBeInTheDocument();
    expect(await screen.findByText('TabbyAPI · koala · 32k')).toBeInTheDocument();
    expect(screen.queryByLabelText('Expand TabbyAPI')).not.toBeInTheDocument();
  });

  it('falls back to the deployment name when clusters have not loaded', async () => {
    listClusters.mockResolvedValue([] as never);
    setup();
    expect(await screen.findByText('TabbyAPI · Tabbyapi-Production · 32k')).toBeInTheDocument();
  });

  it('collapses the gateway to one line whatever its size', async () => {
    setup();
    expect(await screen.findByText('OpenRouter')).toBeInTheDocument();
    expect(screen.queryByText('anthropic')).not.toBeInTheDocument();
  });
});

describe('vendors and free', () => {
  it('lists free ahead of the vendors once the gateway is open', async () => {
    setup();
    fireEvent.click(await screen.findByLabelText('Expand OpenRouter'));
    expect(screen.getByText('Free')).toBeInTheDocument();
    expect(screen.getByText('anthropic')).toBeInTheDocument();
  });

  it('groups a zero-priced model under Free even though it is not named ":free"', async () => {
    setup();
    fireEvent.click(await screen.findByLabelText('Expand OpenRouter'));
    fireEvent.click(screen.getByLabelText('Expand Free'));
    expect(screen.getByText('vendor/quiet-freebie')).toBeInTheDocument();
  });

  it('drops the vendor from a row nested under it', async () => {
    setup();
    fireEvent.click(await screen.findByLabelText('Expand OpenRouter'));
    fireEvent.click(screen.getByLabelText('Expand anthropic'));
    expect(screen.getByText('claude-opus-5-fast')).toBeInTheDocument();
  });
});

describe('prices', () => {
  it('shows dollars per million tokens beside the context window', async () => {
    setup();
    fireEvent.click(await screen.findByLabelText('Expand OpenRouter'));
    fireEvent.click(screen.getByLabelText('Expand anthropic'));
    expect(screen.getByText('$10/$50')).toBeInTheDocument();
    expect(screen.getByText('1M')).toBeInTheDocument();
  });

  it('badges the Intelligence Index beside the window and price', async () => {
    setup();
    fireEvent.click(await screen.findByLabelText('Expand OpenRouter'));
    fireEvent.click(screen.getByLabelText('Expand anthropic'));
    expect(screen.getByTitle('Artificial Analysis Intelligence Index')).toHaveTextContent('71');
  });

  it('shows no badge for a model their catalogue did not score', async () => {
    setup();
    fireEvent.click(await screen.findByLabelText('Expand OpenRouter'));
    fireEvent.click(screen.getByLabelText('Expand google'));
    expect(screen.queryByTitle('Artificial Analysis Intelligence Index')).not.toBeInTheDocument();
  });

  it('says free rather than a price', async () => {
    setup();
    fireEvent.click(await screen.findByLabelText('Expand OpenRouter'));
    fireEvent.click(screen.getByLabelText('Expand Free'));
    expect(screen.getByText('free')).toBeInTheDocument();
  });

  it('shows no price for a local model, which is not billed per token', async () => {
    setup();
    await screen.findByText('turboderp/Qwen3.8-27B-exl3 · Tabbyapi-Production');
    expect(screen.queryByText(/\$/)).not.toBeInTheDocument();
  });
});

describe('gateways that are not set up', () => {
  it('lists a preset with no models under its own heading', async () => {
    setup();
    expect(await screen.findByText('Not set up')).toBeInTheDocument();
    expect(screen.getByText('Groq')).toBeInTheDocument();
  });

  it('does not list a gateway that is already configured', async () => {
    setup();
    await screen.findByText('Not set up');
    expect(screen.getAllByText('OpenRouter')).toHaveLength(1);
  });

  it('says what each one needs to be set up, as the catalogue says it', async () => {
    listLlmProviders.mockResolvedValue([
      { provider: 'groq', label: 'Groq', modelCount: 0, hasKey: false, needs: 'an API key' },
      { provider: 'radiance', label: 'Radiance', modelCount: 0, hasKey: false, needs: 'its address and its key' },
      { provider: 'custom', label: 'Custom Endpoint', modelCount: 0, hasKey: false, needs: 'an endpoint address and a model name' },
    ] as never);
    setup({ onConfigure: vi.fn() });
    expect((await screen.findByText('Groq')).closest('button')).toHaveAttribute('title', 'Set up Groq: it needs an API key');
    expect(screen.getByText('Radiance').closest('button')).toHaveAttribute('title', 'Set up Radiance: it needs its address and its key');
    expect(screen.getByText('Custom Endpoint').closest('button')).toHaveAttribute('title', 'Set up Custom Endpoint: it needs an endpoint address and a model name');
  });

  it('sends you somewhere to add a key', async () => {
    const onConfigure = vi.fn();
    setup({ onConfigure });
    fireEvent.click(await screen.findByText('Groq'));
    expect(onConfigure).toHaveBeenCalledWith('groq');
  });

  it('is inert when the surface offers nowhere to go', async () => {
    setup();
    expect((await screen.findByText('Groq')).closest('button')).toBeDisabled();
  });
});

describe('filtering and choosing', () => {
  it('opens matching branches, so a search never looks empty', async () => {
    setup();
    await screen.findByText('OpenRouter');
    fireEvent.change(screen.getByLabelText('Filter models'), { target: { value: 'gemini' } });
    expect(screen.getByText('gemini')).toBeInTheDocument();
    expect(screen.queryByText('anthropic')).not.toBeInTheDocument();
  });

  it('reports the chosen model', async () => {
    const { onSelect } = setup();
    fireEvent.click(await screen.findByLabelText('Expand OpenRouter'));
    fireEvent.click(screen.getByLabelText('Expand google'));
    fireEvent.click(screen.getByText('gemini'));
    expect(onSelect).toHaveBeenCalledWith('google/gemini');
  });

  it('opens down to the current choice without it being hunted for', async () => {
    setup({ selectedId: 'anthropic/claude-opus-5-fast' });
    expect(await screen.findByText('claude-opus-5-fast')).toBeInTheDocument();
  });

  it('says where a model comes from when there is none, by the pages\' own names', async () => {
    listLlmProviders.mockResolvedValue([]);
    setup({ models: [] });
    expect(await screen.findByText('No models yet: run a model on one of your machines, or connect a provider under Settings → Connections.')).toBeInTheDocument();
  });

  it('says so when nothing matches', async () => {
    setup();
    await screen.findByText('OpenRouter');
    fireEvent.change(screen.getByLabelText('Filter models'), { target: { value: 'zzz' } });
    expect(screen.getByText(/No model matches/)).toBeInTheDocument();
  });
});

describe('ModelPicker — agents on your machines', () => {
  beforeEach(() => {
    listLlmProviders.mockResolvedValue([]);
    listClusters.mockResolvedValue([]);
    useLocalAgentDevices.mockReturnValue({ data: [{
      id: 'd1', name: 'desk', rootDir: '/home/me/koala', createdAt: 't', online: true, manualAgents: [],
      agents: [
        { id: 'antigravity', title: 'Antigravity', state: 'ready', source: 'found' },
        { id: 'claude-code', title: 'Claude Code', state: 'needs-adapter', source: 'found' },
      ],
    }] } as unknown as ReturnType<typeof localAgentsApi.useLocalAgentDevices>);
  });

  it('keeps each machine folded like a gateway, offers its ready agents inside, and shows one that is not ready without letting it be picked', async () => {
    const onManage = vi.fn();
    const { onSelect } = setup({ machines: { onManage } });

    expect(screen.queryByTitle('Antigravity answers on desk, with its own tools')).toBeNull();
    fireEvent.click(await screen.findByLabelText('Expand desk'));
    fireEvent.click(screen.getByTitle('Antigravity answers on desk, with its own tools'));
    expect(onSelect).toHaveBeenCalledWith('machine:d1:antigravity');

    expect(screen.getByTitle('Claude Code on desk: needs its adapter')).toBeDisabled();
    expect(screen.getByText('needs its adapter')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'manage' }));
    expect(onManage).toHaveBeenCalled();
  });

  it('opens an agent with models into one choice per model, and keeps the machine and agent open around the one picked', async () => {
    useLocalAgentDevices.mockReturnValue({ data: [{
      id: 'd1', name: 'desk', rootDir: '/home/me/koala', createdAt: 't', online: true, manualAgents: [],
      agents: [{ id: 'antigravity', title: 'Antigravity', state: 'ready', source: 'found', model: 'flash', models: [{ id: 'flash', name: 'Gemini 3.8 Flash' }, { id: 'argon', name: 'Gemini 4 Argon' }] }],
    }] } as unknown as ReturnType<typeof localAgentsApi.useLocalAgentDevices>);
    const { onSelect } = setup({ machines: {} });

    fireEvent.click(await screen.findByLabelText('Expand desk'));
    expect(screen.queryByText('Gemini 4 Argon')).toBeNull();
    fireEvent.click(screen.getByLabelText('Expand Antigravity on desk'));
    fireEvent.click(screen.getByText('Gemini 4 Argon'));
    expect(onSelect).toHaveBeenCalledWith('machine:d1:antigravity:argon');

    cleanup();
    setup({ machines: {}, selectedId: 'machine:d1:antigravity:argon' });
    expect(await screen.findByText('Gemini 4 Argon')).toBeInTheDocument();
    expect(screen.getByLabelText('Collapse desk')).toBeInTheDocument();
  });

  it('counts the choices on your machines among the models it offers to filter', async () => {
    useLocalAgentDevices.mockReturnValue({ data: [{
      id: 'd1', name: 'desk', rootDir: '/home/me/koala', createdAt: 't', online: true, manualAgents: [],
      agents: [
        { id: 'antigravity', title: 'Antigravity', state: 'ready', source: 'found', model: 'flash', models: [{ id: 'flash', name: 'Gemini 3.8 Flash' }, { id: 'argon', name: 'Gemini 4 Argon' }] },
        { id: 'claude-code', title: 'Claude Code', state: 'ready', source: 'found' },
      ],
    }] } as unknown as ReturnType<typeof localAgentsApi.useLocalAgentDevices>);
    setup({ machines: {} });
    expect(await screen.findByPlaceholderText(`Filter ${models.length + 3} models...`)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Filter models'), { target: { value: 'argon' } });
    expect(screen.getByText('Gemini 4 Argon')).toBeInTheDocument();
    expect(screen.queryByText(/No model matches/)).toBeNull();
    expect(screen.getByText(`1 of ${models.length + 3} match.`)).toBeInTheDocument();
  });

  it('lists no machines where a machine cannot answer', async () => {
    setup();
    await screen.findByText('Local');
    expect(screen.queryByText('My machines')).toBeNull();
    expect(useLocalAgentDevices).not.toHaveBeenCalled();
  });
});
