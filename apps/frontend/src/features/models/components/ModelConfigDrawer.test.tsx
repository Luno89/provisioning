import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ModelConfigDrawer } from './ModelConfigDrawer';
import * as modelsApi from '../api';
import * as credentialsApi from '../../infrastructure/api/credentials';
import type { ModelProvider } from '../api';

vi.mock('../api', async (orig) => ({
  ...(await orig<typeof modelsApi>()),
  listModels: vi.fn(),
  useDefaultModel: vi.fn(),
}));

vi.mock('../../infrastructure/api/credentials', async (orig) => ({
  ...(await orig<typeof import('../../infrastructure/api/credentials')>()),
  listLlmProviders: vi.fn().mockResolvedValue([]),
}));

vi.mock('../../infrastructure/api/clusters', async (orig) => ({
  ...(await orig<typeof import('../../infrastructure/api/clusters')>()),
  listClusters: vi.fn().mockResolvedValue([]),
}));

vi.mock('../../machines/api', async (orig) => ({
  ...(await orig<typeof import('../../machines/api')>()),
  useLocalAgentDevices: () => ({ data: [{ id: 'd1', name: 'desk', rootDir: '/home/me', createdAt: 't', online: true, manualAgents: [], agents: [{ id: 'antigravity', title: 'Antigravity', state: 'ready', source: 'found' }] }] }),
}));

const listModels = vi.mocked(modelsApi.listModels);
const useDefaultModel = vi.mocked(modelsApi.useDefaultModel);

const model = (id: string, name: string): ModelProvider =>
  ({ id, name: `OpenRouter · ${name}`, source: 'endpoint', sourceLabel: 'OpenRouter', model: name }) as ModelProvider;

const setup = (selectedModelId: string | null, defaultId: string | null = 'd1', runsOn: { runsOnId?: string; cannotRun?: string } = { runsOnId: selectedModelId ?? defaultId ?? 'none' }) => {
  const onSelectModel = vi.fn();
  const onClose = vi.fn();
  const onReach = vi.fn();
  listModels.mockResolvedValue([model('d1', 'anthropic/opus'), model('m2', 'google/gemini')]);
  useDefaultModel.mockReturnValue({
    data: { defaultModelId: defaultId, globalModelOverride: false },
  } as never);

  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <ModelConfigDrawer isOpen onClose={onClose} selectedModelId={selectedModelId} runsOnId={runsOn.runsOnId} cannotRun={runsOn.cannotRun} onSelectModel={onSelectModel} reach="handoffs" onReach={onReach} />
    </QueryClientProvider>,
  );
  return { onSelectModel, onClose, onReach };
};

beforeEach(() => vi.clearAllMocks());

describe('ModelConfigDrawer', () => {
  it('renders nothing when closed, so it costs no query', () => {
    useDefaultModel.mockReturnValue({
      data: { defaultModelId: null, globalModelOverride: false },
    } as never);
    const qc = new QueryClient();
    const { container } = render(
      <QueryClientProvider client={qc}>
        <ModelConfigDrawer isOpen={false} onClose={vi.fn()} selectedModelId={null} runsOnId={undefined} cannotRun={undefined} onSelectModel={vi.fn()} reach="handoffs" onReach={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('names the account default as what answers when nothing is pinned', async () => {
    setup(null);
    expect(await screen.findByText('(account default)')).toBeInTheDocument();
    expect(await screen.findByText('[OpenRouter] anthropic/opus')).toBeInTheDocument();
  });

  it('says the account default is set where it is, on Models', async () => {
    setup(null);
    expect(await screen.findByText(/Set the account default on Models\./)).toBeInTheDocument();
  });

  it('pins a model and closes', async () => {
    const { onSelectModel, onClose } = setup(null);
    fireEvent.click(await screen.findByLabelText('Expand OpenRouter'));
    fireEvent.click(screen.getByLabelText('Expand google'));
    fireEvent.click(screen.getByText('gemini'));
    expect(onSelectModel).toHaveBeenCalledWith('m2');
    expect(onClose).toHaveBeenCalled();
  });

  it.each([
    ['Connections, for a provider with no key yet', () => screen.findByTitle(/^Set up Groq/), '#/settings/connections'],
    ['Machines, to manage them', () => screen.findByRole('button', { name: 'manage' }), '#/machines'],
  ] as const)('closes and leads to %s', async (_, way, hash) => {
    vi.mocked(credentialsApi.listLlmProviders).mockResolvedValue([{ provider: 'groq', key: 'groq', label: 'Groq', needs: 'an API key', modelCount: 0, hasKey: false }] as never);
    window.history.replaceState(null, '', '#/chat');
    const { onClose, onSelectModel } = setup(null);
    fireEvent.click(await way());
    expect(window.location.hash).toBe(hash);
    expect(onClose).toHaveBeenCalled();
    expect(onSelectModel).not.toHaveBeenCalled();
  });

  it('hands the conversation back to the account default', async () => {
    const { onSelectModel } = setup('m2');
    fireEvent.click(await screen.findByText(/Follow the account default/));
    expect(onSelectModel).toHaveBeenCalledWith(null);
  });

  it('names the model the chat\'s agent is routed to when nothing is pinned and the agent has its own', async () => {
    setup(null, 'd1', { runsOnId: 'm2' });
    expect(await screen.findByText('[OpenRouter] google/gemini')).toBeInTheDocument();
    expect(screen.getByText('(the agent\'s own)')).toBeInTheDocument();
    expect(screen.queryByText('(account default)')).not.toBeInTheDocument();
  });

  it('says why nothing can run the chat, as the backend says it, when there is no account default to fall back to', async () => {
    setup(null, null, { cannotRun: 'No models available.' });
    expect(await screen.findByText('No models available. Pick one below.')).toBeInTheDocument();
  });

  it('asks how far a chosen model reaches, the agents it hands work to by default, and changes it on a click', () => {
    const { onReach } = setup('m2');
    expect(screen.getByLabelText(/This chat and the agents it hands work to/)).toBeChecked();
    fireEvent.click(screen.getByLabelText(/This chat only/));
    expect(onReach).toHaveBeenCalledWith('chat');
  });

  it('does not ask how far the account default reaches, since every agent follows its own', () => {
    setup(null);
    expect(screen.queryByText('Use it for')).not.toBeInTheDocument();
  });
});
