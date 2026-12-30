import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import AgentConfigDrawer from './AgentConfigDrawer';
import { useShellStore } from '../../platform/stores/shell.js';
import { saysItCouldNotRead } from '../../../test/read-failed';

vi.mock('../api/agents', async (orig) => ({
  ...(await orig<typeof import('../api/agents.js')>()),
  listAgents: vi.fn().mockResolvedValue([
    {
      slug: 'koala', ownerId: undefined, name: 'Koala', description: 'The default conversationalist.',
      version: '1', prompt: '', guidance: '', returns: '', failures: [], procedure: 'procedure: tool-rounds',
      tools: [], agents: [], environment: { terminal: false, filesystem: false, egress: false, git: false, workspace: false, languages: [] },
      model: undefined, mine: false,
    },
    {
      slug: 'heron', ownerId: 'u-1', name: 'Heron', description: 'Does careful ground-truth writes.',
      version: '2', prompt: '', guidance: 'Always check before writing.', returns: '', failures: [], procedure: 'procedure: tool-rounds',
      tools: ['read', 'write'], agents: [], environment: { terminal: true, filesystem: true, egress: false, git: true, workspace: true, languages: ['bash'] },
      model: { endpointId: 'm2' }, mine: true,
    },
    {
      slug: 'drift', ownerId: undefined, name: 'Drift', description: '',
      version: '1', prompt: '', guidance: '', returns: '', failures: [], procedure: 'procedure: tool-rounds',
      tools: [], agents: [], environment: { terminal: false, filesystem: false, egress: false, git: false, workspace: false, languages: [] },
      model: undefined, mine: false,
    },
  ] as never),
}));

vi.mock('../../models/api', async (orig) => ({
  ...(await orig<typeof import('../../models/api.js')>()),
  listModels: vi.fn().mockResolvedValue([
    { id: 'm1', name: 'First', source: 'endpoint', model: 'm1-model', sourceLabel: 'Primary' },
    { id: 'm2', name: 'Second', source: 'endpoint', model: 'm2-model', sourceLabel: 'Secondary' },
  ] as never),
}));

vi.mock('../../../api/client', async (importOriginal) => (await import('../../../test/mocked-api')).mockedApi(importOriginal, 'get'));

function renderDrawer(props: { selectedAgentSlug?: string } = {}) {
  const onSelectAgent = vi.fn();
  const onClose = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const utils = render(
    <QueryClientProvider client={client}>
      <AgentConfigDrawer
        isOpen
        onClose={onClose}
        selectedAgentSlug={props.selectedAgentSlug ?? 'koala'}
        onSelectAgent={onSelectAgent}
      />
    </QueryClientProvider>,
  );
  return { onSelectAgent, onClose, ...utils };
}

describe('AgentConfigDrawer', () => {
  beforeEach(() => {
    useShellStore.setState({ view: 'chat' });
  });

  it('lists the seeded and owned agents, marking which one is active', async () => {
    renderDrawer({ selectedAgentSlug: 'koala' });

    await screen.findByText(/Agents \(3\)/);

    const koalaRow = await screen.findByRole('button', { name: /Koala/ });
    expect(koalaRow).toHaveTextContent('seed');
    expect(koalaRow).toHaveTextContent('Active');

    const heronRow = await screen.findByRole('button', { name: /Heron/ });
    expect(heronRow).toHaveTextContent('Yours');
  });

  it('shows the drafted agent\'s details, including its model pick and grants', async () => {
    const { container } = renderDrawer({ selectedAgentSlug: 'koala' });

    await screen.findByRole('button', { name: /Koala/ });
    expect(screen.getByText(/follows this conversation's model pick/)).toBeInTheDocument();
    expect(screen.getByText('No tools granted — pure conversation only.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Heron/ }));
    expect(screen.getByText('read')).toBeInTheDocument();
    expect(screen.getByText('write')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByText(/m2-model/)).toBeInTheDocument(),
    );
    expect(screen.getByText(/Always check before writing/)).toBeInTheDocument();
    expect(container.textContent).toContain('terminal');
    expect(container.textContent).toContain('bash');
  });

  it('says it could not read the agents, with Try again, and lists them once Koala answers', async () => {
    const agentsApi = await import('../api/agents');
    vi.mocked(agentsApi.listAgents).mockRejectedValueOnce(new Error('Request failed with status code 502'));
    renderDrawer({ selectedAgentSlug: 'koala' });
    await saysItCouldNotRead('agents', 'Request failed with status code 502', () => screen.findByRole('button', { name: /Koala/ }));
  });

  it('says it could not read the models rather than that an agent with its own follows the conversation\'s pick, and names it once it answers again', async () => {
    const modelsApi = await import('../../models/api');
    vi.mocked(modelsApi.listModels).mockRejectedValueOnce(new Error('Request failed with status code 500'));
    renderDrawer({ selectedAgentSlug: 'heron' });
    const notice = await screen.findByRole('alert');
    expect(notice).toHaveTextContent('Koala could not read its models: Request failed with status code 500');
    expect(screen.queryByText(/follows this conversation's model pick/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/m2-model/)).toBeInTheDocument();
  });

  it('says it could not read the machines rather than that the machine an agent runs on is gone, and names it once they answer again', async () => {
    const agentsApi = await import('../api/agents');
    const { api } = await import('../../../api/client');
    const [, heron] = await agentsApi.listAgents();
    vi.mocked(agentsApi.listAgents).mockResolvedValueOnce([{ ...heron!, model: { endpointId: 'machine:d1:claude-code' } }]);
    const desk = [{ id: 'd1', name: 'desk', rootDir: '/home', createdAt: 't', online: true, manualAgents: [], agentSignIns: {}, agents: [{ id: 'claude-code', title: 'Claude Code', state: 'ready' }] }];
    vi.mocked(api.get!).mockRejectedValueOnce(new Error('Request failed with status code 500')).mockResolvedValue({ data: desk });
    renderDrawer({ selectedAgentSlug: 'heron' });
    const notice = await screen.findByRole('alert');
    expect(notice).toHaveTextContent('Koala could not read its machines: Request failed with status code 500');
    expect(screen.queryByText(/a machine that is gone/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Claude Code · desk')).toBeInTheDocument();
  });

  it.each(['open Agents', 'Open on Agents'])('closes and leads to Agents on "%s", choosing no agent on the way', async (way) => {
    window.history.replaceState(null, '', '#/chat');
    const { onSelectAgent, onClose } = renderDrawer({ selectedAgentSlug: 'heron' });
    fireEvent.click(await screen.findByRole('button', { name: way }));
    expect(window.location.hash).toBe('#/agents');
    expect(onClose).toHaveBeenCalled();
    expect(onSelectAgent).not.toHaveBeenCalled();
  });

  it('commits the drafted agent and closes', async () => {
    const { onSelectAgent, onClose } = renderDrawer({ selectedAgentSlug: 'koala' });

    await screen.findByRole('button', { name: /Koala/ });
    fireEvent.click(screen.getByRole('button', { name: /Heron/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Use this agent/i }));

    expect(onSelectAgent).toHaveBeenCalledWith('heron');
    expect(onClose).toHaveBeenCalled();
  });

  it('points the operator at Agents for deep editing', async () => {
    renderDrawer({ selectedAgentSlug: 'koala' });

    await screen.findByRole('button', { name: /Koala/ });
    fireEvent.click(screen.getByRole('button', { name: /Open on Agents/i }));
    expect(useShellStore.getState().view).toBe('agents');
  });
});