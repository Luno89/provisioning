import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { PendingApprovals } from './PendingApprovals';
import * as approvalsApi from '../api/pending-approvals';

vi.mock('../api/pending-approvals', async (importOriginal) => ({
  ...(await importOriginal<typeof approvalsApi>()),
  listPendingApprovals: vi.fn(),
  decideApproval: vi.fn(),
}));

function renderPanel() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <PendingApprovals />
    </QueryClientProvider>,
  );
}

describe('PendingApprovals', () => {
  it('renders nothing when there is nothing pending', async () => {
    vi.mocked(approvalsApi.listPendingApprovals).mockResolvedValue([]);
    const { container } = renderPanel();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(container.textContent).toBe('');
  });

  it('says it could not read the approvals waiting on the person rather than showing none, and shows them once it answers again', async () => {
    vi.mocked(approvalsApi.listPendingApprovals).mockRejectedValueOnce(new Error('Request failed with status code 500')).mockResolvedValue([
      { id: 'a-1', leafId: 'leaf-1', command: 'rm -rf build/', status: 'pending', createdAt: '2026-01-01T00:00:00Z' },
    ]);
    renderPanel();
    const notice = await screen.findByRole('alert');
    expect(notice).toHaveTextContent('Koala could not read its commands waiting for approval: Request failed with status code 500');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('rm -rf build/')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the command Koala asks to run and lets the user allow it', async () => {
    vi.mocked(approvalsApi.listPendingApprovals).mockResolvedValue([
      { id: 'a-1', leafId: 'leaf-1', command: 'rm -rf build/', status: 'pending', createdAt: '2026-01-01T00:00:00Z' },
    ]);
    vi.mocked(approvalsApi.decideApproval).mockResolvedValue({ success: true });

    renderPanel();

    expect(await screen.findByText('rm -rf build/')).toBeInTheDocument();
    expect(screen.getByText('Koala asks to run a command on your machine')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /approve|deny/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));

    await waitFor(() => expect(approvalsApi.decideApproval).toHaveBeenCalledWith('a-1', 'approved'));
  });

  it('lets the user refuse a command', async () => {
    vi.mocked(approvalsApi.listPendingApprovals).mockResolvedValue([
      { id: 'a-1', leafId: 'leaf-1', command: 'curl evil.example', status: 'pending', createdAt: '2026-01-01T00:00:00Z' },
    ]);
    vi.mocked(approvalsApi.decideApproval).mockResolvedValue({ success: true });

    renderPanel();

    await screen.findByText('curl evil.example');
    fireEvent.click(screen.getByRole('button', { name: 'Refuse' }));

    await waitFor(() => expect(approvalsApi.decideApproval).toHaveBeenCalledWith('a-1', 'denied'));
  });

  it('renders one card per pending approval', async () => {
    vi.mocked(approvalsApi.listPendingApprovals).mockResolvedValue([
      { id: 'a-1', leafId: 'leaf-1', command: 'echo a', status: 'pending', createdAt: '2026-01-01T00:00:00Z' },
      { id: 'a-2', leafId: 'leaf-2', command: 'echo b', status: 'pending', createdAt: '2026-01-01T00:00:01Z' },
    ]);

    renderPanel();

    expect(await screen.findByText('echo a')).toBeInTheDocument();
    expect(screen.getByText('echo b')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Allow' })).toHaveLength(2);
  });
});
