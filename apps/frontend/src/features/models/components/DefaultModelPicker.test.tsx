import { act, cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { DefaultModelPicker } from './DefaultModelPicker';
import * as modelsApi from '../api';
import * as credentialsApi from '../../infrastructure/api/credentials';
import * as clustersApi from '../../infrastructure/api/clusters';
import * as machinesApi from '../../machines/api';
import { refused } from '../../../test/refused';
import type { ModelProvider } from '../api';

vi.mock('../api', async (orig) => ({
  ...(await orig<typeof modelsApi>()),
  listModels: vi.fn().mockResolvedValue([]),
  useDefaultModel: vi.fn(),
  setDefaultModel: vi.fn(),
  setGlobalModelOverride: vi.fn(),
}));
vi.mock('../../infrastructure/api/credentials', async (orig) => ({
  ...(await orig<typeof credentialsApi>()),
  listLlmProviders: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../infrastructure/api/clusters', async (orig) => ({
  ...(await orig<typeof clustersApi>()),
  listClusters: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../machines/api', async (orig) => ({
  ...(await orig<typeof machinesApi>()),
  useLocalAgentDevices: () => ({ data: [{ id: 'd1', name: 'desk', rootDir: '/home/me', createdAt: 't', online: true, manualAgents: [], agents: [{ id: 'antigravity', title: 'Antigravity', state: 'ready', source: 'found' }] }] }),
}));

const useDefaultModel = vi.mocked(modelsApi.useDefaultModel);
const setGlobalModelOverride = vi.mocked(modelsApi.setGlobalModelOverride);

const setup = (globalModelOverride: boolean) => {
  useDefaultModel.mockReturnValue({
    data: { defaultModelId: 'm1', globalModelOverride },
  } as never);
  show();
};

const show = () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <DefaultModelPicker />
    </QueryClientProvider>,
  );
};

beforeEach(() => vi.clearAllMocks());

describe('a default that cannot run Koala\'s chats', () => {
  it('says so beside it, with why', async () => {
    vi.mocked(modelsApi.listModels).mockResolvedValue([{ id: 'm1', name: 'Qwen-Plain', source: 'deployment', kind: 'vllm', model: 'Qwen/Qwen2.5-0.5B-Instruct', chatProblem: 'It is served without tool calling, which every Koala chat uses: turn tool calling on in its settings.' }]);
    setup(false);
    expect(await screen.findByText(/cannot run Koala's chats\. It is served without tool calling, which every Koala chat uses: turn tool calling on in its settings\./)).toBeInTheDocument();
  });
});

describe('a default that runs Koala\'s chats', () => {
  it('names it, where it is served from, and nothing else', async () => {
    vi.mocked(modelsApi.listModels).mockResolvedValue([{ id: 'm1', name: 'Qwen-Tools', source: 'deployment', kind: 'tabbyapi', model: 'Qwen/Qwen3-8B' }]);
    setup(false);
    expect(await screen.findByText((_, element) => element?.textContent === 'Currently: [TabbyAPI] Qwen/Qwen3-8B · Qwen-Tools')).toBeInTheDocument();
    expect(screen.queryByText(/cannot run Koala's chats/)).toBeNull();
  });
});

describe('choosing the default', () => {
  const chosen = async () => {
    vi.mocked(modelsApi.listModels).mockResolvedValue([
      { id: 'm1', name: 'OpenRouter · anthropic/opus', source: 'endpoint', sourceLabel: 'OpenRouter', model: 'anthropic/opus' },
      { id: 'm2', name: 'OpenRouter · google/gemini', source: 'endpoint', sourceLabel: 'OpenRouter', model: 'google/gemini' },
    ] as ModelProvider[]);
    setup(false);
    await screen.findByText('[OpenRouter] anthropic/opus');
  };

  it('saves the model picked, and says so', async () => {
    vi.mocked(modelsApi.setDefaultModel).mockImplementation(async (id) => id);
    await chosen();
    fireEvent.click(screen.getByLabelText('Expand google'));
    fireEvent.click(screen.getByText('gemini'));
    await waitFor(() => expect(modelsApi.setDefaultModel).toHaveBeenCalledWith('m2'));
    expect(await screen.findByText('Default model saved.')).toBeInTheDocument();
  });

  it('clears it, and says so', async () => {
    vi.mocked(modelsApi.setDefaultModel).mockImplementation(async (id) => id);
    await chosen();
    fireEvent.click(screen.getByRole('button', { name: 'Clear the default' }));
    await waitFor(() => expect(modelsApi.setDefaultModel).toHaveBeenCalledWith(null));
    expect(await screen.findByText('Default cleared.')).toBeInTheDocument();
  });

  it('says why it could not be saved', async () => {
    vi.mocked(modelsApi.setDefaultModel).mockRejectedValue(refused(409, { error: 'That model is no longer in your list.' }));
    await chosen();
    fireEvent.click(screen.getByRole('button', { name: 'Clear the default' }));
    expect(await screen.findByText('That model is no longer in your list.')).toBeInTheDocument();
  });

  it('shows a failed save as failed, and the default that is really saved', async () => {
    vi.mocked(modelsApi.setDefaultModel).mockRejectedValue(refused(409, { error: 'That model is no longer in your list.' }));
    await chosen();
    let really = 'm1';
    useDefaultModel.mockImplementation(function useSaved() {
      return useQuery({ queryKey: modelsApi.defaultModelKeys.current(), queryFn: async () => ({ defaultModelId: really, globalModelOverride: false }) }) as never;
    });
    cleanup();
    show();
    await screen.findByText('[OpenRouter] anthropic/opus');
    really = 'm2';
    fireEvent.click(screen.getByRole('button', { name: 'Clear the default' }));

    const failed = await screen.findByRole('alert');
    expect(failed).toHaveTextContent('Not saved: That model is no longer in your list.');
    expect(failed.className).toMatch(/red/);
    expect(failed.className).not.toMatch(/emerald/);
    expect(await screen.findByText('[OpenRouter] google/gemini')).toBeInTheDocument();
  });

  it('leads to Connections for a provider with no key yet, and to Machines for the person\'s machines', async () => {
    vi.mocked(credentialsApi.listLlmProviders).mockResolvedValue([{ provider: 'groq', key: 'groq', label: 'Groq', needs: 'an API key', modelCount: 0, hasKey: false }] as never);
    await chosen();
    fireEvent.click(await screen.findByTitle(/^Set up Groq/));
    expect(window.location.hash).toBe('#/settings/connections');
    fireEvent.click(await screen.findByRole('button', { name: 'manage' }));
    expect(window.location.hash).toBe('#/machines');
  });
});

describe('how long the picker says a change was saved', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  const clear = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Clear the default' }));
    await pass(0);
  };

  it('stops saying so after four seconds', async () => {
    vi.mocked(modelsApi.setDefaultModel).mockResolvedValue(null);
    setup(false);
    await clear();
    await pass(3999);
    expect(screen.getByText('Default cleared.')).toBeInTheDocument();
    await pass(1);
    expect(screen.queryByText('Default cleared.')).toBeNull();
  });

  it('keeps saying a later change was not saved', async () => {
    vi.mocked(modelsApi.setDefaultModel).mockResolvedValueOnce(null).mockRejectedValueOnce(refused(409, { error: 'That model is no longer in your list.' }));
    setup(false);
    await clear();
    expect(screen.getByText('Default cleared.')).toBeInTheDocument();
    await pass(2000);
    await clear();
    expect(screen.getByRole('alert')).toHaveTextContent('Not saved: That model is no longer in your list.');
    await pass(10_000);
    expect(screen.getByRole('alert')).toHaveTextContent('Not saved: That model is no longer in your list.');
  });
});

describe('the override toggle', () => {
  it('reads off, explaining that an agent keeps its own model', () => {
    setup(false);
    const toggle = screen.getByRole('switch', { name: /override every agent/i });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByText(/an agent that names its own model keeps it/i)).toBeInTheDocument();
  });

  it('reads on, and says how to get back', () => {
    setup(true);
    expect(screen.getByRole('switch', { name: /override every agent/i })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText(/Turning this off puts each agent back on its own/i)).toBeInTheDocument();
  });

  it('turns the override on', async () => {
    setGlobalModelOverride.mockResolvedValue(true);
    setup(false);
    fireEvent.click(screen.getByRole('switch', { name: /override every agent/i }));
    await waitFor(() => expect(setGlobalModelOverride).toHaveBeenCalledWith(true));
  });

  it('turns it back off, which is what returns agents to their own models', async () => {
    setGlobalModelOverride.mockResolvedValue(false);
    setup(true);
    fireEvent.click(screen.getByRole('switch', { name: /override every agent/i }));
    await waitFor(() => expect(setGlobalModelOverride).toHaveBeenCalledWith(false));
    expect(await screen.findByText(/back on the models they name/i)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows a switch that could not be saved as failed, with why', async () => {
    setGlobalModelOverride.mockRejectedValue(refused(409, { error: 'Set a default model first.' }));
    setup(false);
    fireEvent.click(screen.getByRole('switch', { name: /override every agent/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Not saved: Set a default model first.');
    expect(screen.getByRole('switch', { name: /override every agent/i })).toHaveAttribute('aria-checked', 'false');
  });
});
