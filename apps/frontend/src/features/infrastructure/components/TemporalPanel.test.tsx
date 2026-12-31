import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useShellStore } from '../../platform/stores/shell';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import TemporalPanel from './TemporalPanel';
import * as temporalApi from '../api/temporal';
import { saysItCouldNotRead } from '../../../test/read-failed';

vi.mock('../api/temporal', async (importOriginal) => ({
  ...(await importOriginal<typeof temporalApi>()),
  getTemporalStatus: vi.fn(),
  getWorkflowCount: vi.fn(),
  listWorkflows: vi.fn(),
  getWorkflow: vi.fn(),
  cancelWorkflow: vi.fn(),
}));

const wentBack = vi.fn();

const COUNTS ={ total: 2, running: 1, completed: 1, failed: 0, timedOut: 0 };

const renderPanel = (
  workflows: temporalApi.WorkflowSummary[],
  status: temporalApi.TemporalStatus = { connected: true, serverVersion: '1.25.0' },
  access: { seesAll?: boolean } = {},
) => {
  if (access.seesAll) useShellStore.setState({ user: { ...(useShellStore.getState().user ?? { id: 'op', email: 'op@example.com' }), permissions: { 'see-all-work': true } } as never });
  vi.mocked(temporalApi.getTemporalStatus).mockResolvedValue(status);
  vi.mocked(temporalApi.getWorkflowCount).mockResolvedValue(COUNTS);
  vi.mocked(temporalApi.listWorkflows).mockImplementation(async (_size, scope) => ({ workflows, all: scope === 'all' }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return { client, ...render(
    <QueryClientProvider client={client}>
      <TemporalPanel onBack={wentBack} />
    </QueryClientProvider>,
  ) };
};

describe('TemporalPanel', () => {
  beforeEach(() => { vi.clearAllMocks(); useShellStore.setState({ user: null }); });

  it('is Everything that ran, beneath Home, and goes back there', async () => {
    renderPanel([]);
    expect(await screen.findByRole('heading', { level: 1, name: 'Everything that ran' })).toBeInTheDocument();
    expect(screen.queryByText('Temporal Workflows')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Back to Home' }));
    expect(wentBack).toHaveBeenCalled();
  });

  it('lists the workflows it was given', async () => {
    renderPanel([
      { workflowId: 'app-deploy-Wordpress-123', type: 'executeDeployAppWorkflow', status: 'RUNNING' },
      { workflowId: 'cluster-provision-dev-456', type: 'ClusterProvisionWorkflow', status: 'COMPLETED' },
    ]);
    await waitFor(() => expect(screen.getByText(/app-deploy-Wordpress-123/)).toBeDefined());
    expect(screen.getByText(/cluster-provision-dev-456/)).toBeDefined();
  });

  it('says the workflows could not be read rather than that there are none, and lists them once Try again reads them', async () => {
    vi.mocked(temporalApi.listWorkflows).mockRejectedValueOnce(new Error('Temporal is not reachable'));
    renderPanel([]);
    expect(await screen.findByRole('alert')).toBeDefined();
    expect(screen.queryByText('No workflow executions found')).toBeNull();
    await saysItCouldNotRead('workflows', 'Temporal is not reachable', () => screen.findByText('No workflow executions found'));
  });

  it('says it could not read whether Temporal is connected rather than that it is not, and says so once Try again reads it', async () => {
    vi.mocked(temporalApi.getTemporalStatus).mockRejectedValueOnce(new Error('Request failed with status code 502'));
    renderPanel([]);
    expect(await screen.findByRole('alert')).toBeDefined();
    expect(screen.queryByText('Disconnected')).toBeNull();
    await saysItCouldNotRead('Temporal connection', 'Request failed with status code 502', () => screen.findByText('Connected'));
  });

  it('says it could not read how many workflows there are rather than showing dashes, and shows them once Try again reads them', async () => {
    vi.mocked(temporalApi.getWorkflowCount).mockRejectedValueOnce(new Error('Request failed with status code 503'));
    renderPanel([]);
    expect(await screen.findByRole('alert')).toBeDefined();
    expect(screen.queryByText('—')).toBeNull();
    await saysItCouldNotRead('workflow counts', 'Request failed with status code 503', () => screen.findByText('2'));
  });

  it('says Temporal is not connected, and why', async () => {
    renderPanel([], { connected: false, reason: 'connection refused' });
    await waitFor(() => expect(screen.getByText('connection refused')).toBeDefined());
    expect(screen.getByText('Disconnected')).toBeDefined();
    expect(screen.queryByText(/app-deploy/)).toBeNull();
  });

  it('survives a status with no serverVersion', async () => {
    renderPanel([{ workflowId: 'w1', status: 'COMPLETED' }], { connected: true });
    await waitFor(() => expect(screen.getByText(/w1/)).toBeDefined());
  });

  it('renders a workflow whose status is not in the colour map', async () => {
    renderPanel([{ workflowId: 'odd-one', status: 'CONTINUED_AS_NEW' }]);
    await waitFor(() => expect(screen.getByText(/odd-one/)).toBeDefined());
  });

  it('offers someone who may see everything a switch between their own and everything, and asks for each', async () => {
    renderPanel([{ workflowId: 'w1', status: 'RUNNING', owner: 'a' }], undefined, { seesAll: true });
    fireEvent.click(await screen.findByRole('button', { name: 'Everything' }));
    await waitFor(() => expect(temporalApi.listWorkflows).toHaveBeenCalledWith(50, 'all'));
    expect(temporalApi.getWorkflowCount).toHaveBeenCalledWith('all');
    expect(screen.getByRole('button', { name: 'Everything' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('keeps the workflows it last read and says since when it could not refresh them, and why', async () => {
    const { client } = renderPanel([{ workflowId: 'w1', status: 'RUNNING', owner: 'a' }]);
    await screen.findByText('w1');
    vi.mocked(temporalApi.listWorkflows).mockRejectedValue(new Error('Temporal is not reachable'));
    await act(() => client.refetchQueries({ queryKey: temporalApi.temporalKeys.workflows(undefined) }));
    expect(await screen.findByText(/^Koala has not been able to refresh its workflows since .+, so what is shown may be out of date: Temporal is not reachable$/)).toBeDefined();
    expect(screen.getByText('w1')).toBeDefined();
    expect(screen.queryByText('The workflows could not be read')).toBeNull();
  });

  it('offers no switch to someone who sees only their own', async () => {
    renderPanel([{ workflowId: 'w1', status: 'RUNNING', owner: 'b' }]);
    await screen.findByText('w1');
    expect(screen.queryByRole('group', { name: 'Whose workflows' })).toBeNull();
  });

  describe('cancelling a running workflow', () => {
    const running = (owner: string) => ({ workflowId: 'run-1', type: 'AgentRunWorkflow', status: 'RUNNING', runId: 'r1', taskQueue: 'engine', owner });
    const open = async (owner: string, access: { seesAll?: boolean } = {}) => {
      vi.mocked(temporalApi.getWorkflow).mockResolvedValue(running(owner));
      renderPanel([running(owner)], undefined, access);
      fireEvent.click(await screen.findByText('run-1'));
    };

    it('says it could not read a workflow\'s details, with Try again, and shows them once it reads them', async () => {
      vi.mocked(temporalApi.getWorkflow).mockRejectedValueOnce(new Error('Request failed with status code 502')).mockResolvedValue(running('bo'));
      renderPanel([running('bo')]);
      fireEvent.click(await screen.findByText('run-1'));
      expect(await screen.findByRole('alert')).toBeDefined();
      expect(screen.queryByText('Could not load workflow details.')).toBeNull();
      await saysItCouldNotRead('workflow details', 'Request failed with status code 502', () => screen.findByText('r1'));
    });

    it('asks first, then cancels the viewer\'s own workflow', async () => {
      useShellStore.setState({ user: { id: 'bo', email: 'bo@example.com' } as never });
      vi.mocked(temporalApi.cancelWorkflow).mockResolvedValue(undefined);
      await open('bo');

      expect(await screen.findByText('you')).toBeDefined();
      fireEvent.click(await screen.findByRole('button', { name: /Cancel workflow/ }));
      expect(temporalApi.cancelWorkflow).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: /Yes, cancel it/ }));

      await waitFor(() => expect(temporalApi.cancelWorkflow).toHaveBeenCalledWith('run-1'));
      expect(await screen.findByText(/Cancel requested/)).toBeDefined();
    });

    it('says why the workflow could not be cancelled', async () => {
      useShellStore.setState({ user: { id: 'bo', email: 'bo@example.com' } as never });
      vi.mocked(temporalApi.cancelWorkflow).mockRejectedValue(Object.assign(new Error('Request failed with status code 503'), { response: { status: 503, data: { error: 'Temporal is not answering since 09:14: connection refused' } } }));
      await open('bo');
      fireEvent.click(await screen.findByRole('button', { name: /Cancel workflow/ }));
      fireEvent.click(screen.getByRole('button', { name: /Yes, cancel it/ }));
      expect(await screen.findByText('Temporal is not answering since 09:14: connection refused')).toBeDefined();
      expect(screen.queryByText(/Cancel requested/)).toBeNull();
    });

    it('lets them change their mind', async () => {
      useShellStore.setState({ user: { id: 'bo', email: 'bo@example.com' } as never });
      await open('bo');
      fireEvent.click(await screen.findByRole('button', { name: /Cancel workflow/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Keep it running' }));
      expect(screen.getByRole('button', { name: /Cancel workflow/ })).toBeDefined();
      expect(temporalApi.cancelWorkflow).not.toHaveBeenCalled();
    });

    it('lets someone who may see everything cancel another\'s, and nobody else', async () => {
      useShellStore.setState({ user: { id: 'ada', email: 'ada@example.com' } as never });
      await open('platform', { seesAll: true });
      expect(await screen.findByText('the platform')).toBeDefined();
      expect(await screen.findByRole('button', { name: /Cancel workflow/ })).toBeDefined();
    });

    it('offers no cancel on a workflow that is not the viewer\'s', async () => {
      useShellStore.setState({ user: { id: 'cy', email: 'cy@example.com' } as never });
      await open('bo');
      await screen.findByText('engine');
      expect(screen.queryByRole('button', { name: /Cancel workflow/ })).toBeNull();
    });
  });
});
