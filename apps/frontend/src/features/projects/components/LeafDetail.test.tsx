import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import LeafDetail from './LeafDetail';
import type { Leaf } from '../lib/leaf-types';
import { localWorkSourceFor, projectWorkSource, WorkSourceContext } from '../lib/work-source';
import * as documentsApi from '../../engine/api/documents';
import * as groveApi from '../api/grove';
import { Queried } from '../../../test/queried';
import { refused } from '../../../test/refused';

vi.mock('../api/grove', async (importOriginal) => (await import('../../../test/mocked-module')).withMocked(() => importOriginal<typeof groveApi>(), 'deleteLeaf', 'cancelLeaf'));

vi.mock('../../engine/api/documents', async (importOriginal) => ({
  ...(await importOriginal<typeof documentsApi>()),
  readDocument: vi.fn(),
}));

const readDocument = vi.mocked(documentsApi.readDocument);

const claimed: Leaf = {
  id: 'l1', branchId: 'b1', title: 'Health endpoint', status: 'claimed', updatedAt: 'now',
  claim: { evidence: 'curl answered 200', at: 'now', commit: 'c0ffee1234567890', files: ['src/health.ts', 'notes/why.md'] },
};

const renderLeaf = (leaf: Leaf, treeId?: string) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><LeafDetail leaf={leaf} treeId={treeId} /></QueryClientProvider>);
};

beforeEach(() => { vi.clearAllMocks(); });

describe('a leaf\'s documents on its page', () => {
  it('lists what its branch changed and opens one at the claimed commit', async () => {
    readDocument.mockResolvedValue({ workspace: 'tree-t1', path: 'notes/why.md', owner: 'koala-u1', repo: 'tree-t1', ref: 'c0ffee1234567890', content: '# Why\n\nBecause.' });
    renderLeaf(claimed, 't1');

    expect(screen.getByRole('button', { name: /src\/health\.ts/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /notes\/why\.md/ }));

    expect(await screen.findByText('Because.')).toBeInTheDocument();
    expect(readDocument).toHaveBeenCalledWith({ workspace: 'tree-t1', path: 'notes/why.md', at: 'c0ffee1234567890', story: 'l1' });
    fireEvent.click(screen.getByRole('button', { name: 'Close document' }));
    expect(screen.queryByText('Because.')).not.toBeInTheDocument();
  });

  it('shows no documents for a leaf that has not claimed', () => {
    const { claim: _claim, ...unclaimed } = claimed;
    renderLeaf({ ...unclaimed, status: 'running' }, 't1');

    expect(screen.queryByText('Documents')).not.toBeInTheDocument();
  });
});

describe('deleting or cancelling a story from its page', () => {
  const DELETE = 'Delete this story';
  const CANCEL = 'Cancel: stop working this story; the rest of the project carries on';
  const asOwner = (leaf: Leaf) => render(
    <WorkSourceContext.Provider value={localWorkSourceFor(true)}><LeafDetail leaf={leaf} treeId="t1" /></WorkSourceContext.Provider>,
    { wrapper: Queried },
  );

  it('deletes it only once the owner confirms, and not when they keep it', async () => {
    const deleteLeaf = vi.mocked(groveApi.deleteLeaf).mockResolvedValue({ ok: true });
    asOwner(claimed);
    fireEvent.click(screen.getByTitle(DELETE));
    expect(screen.getByTestId('confirm-delete')).toHaveTextContent('Delete this story with its tasks and plans? A run in progress is stopped.');
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
    expect(screen.queryByTestId('confirm-delete')).toBeNull();
    expect(deleteLeaf).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTitle(DELETE));
    fireEvent.click(screen.getByRole('button', { name: 'Delete story' }));
    await waitFor(() => expect(deleteLeaf).toHaveBeenCalledWith('l1'));
  });

  it('says why it was not deleted when the Koala refuses', async () => {
    vi.mocked(groveApi.deleteLeaf).mockRejectedValue(refused(409, { error: 'Its run could not be stopped, so it was not deleted' }));
    asOwner(claimed);
    fireEvent.click(screen.getByTitle(DELETE));
    fireEvent.click(screen.getByRole('button', { name: 'Delete story' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Its run could not be stopped, so it was not deleted');
  });

  it('says why it was not cancelled when the Koala refuses', async () => {
    vi.mocked(groveApi.cancelLeaf).mockRejectedValue(refused(503, { error: 'Temporal isn\'t answering' }));
    asOwner({ ...claimed, status: 'running' });
    fireEvent.click(screen.getByTitle(CANCEL));
    expect(await screen.findByRole('alert')).toHaveTextContent('Temporal isn\'t answering');
  });
});

describe('a story\'s page, for someone on the project', () => {
  const asMember = (leaf: Leaf, can: string[]) => render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <WorkSourceContext.Provider value={projectWorkSource(localWorkSourceFor(false), { can: can as never })}>
        <LeafDetail leaf={leaf} treeId="t1" />
      </WorkSourceContext.Provider>
    </QueryClientProvider>,
  );

  it('lets someone whose role holds work cancel a story and review its claim, and leaves deleting it to the owner', () => {
    asMember(claimed, ['see', 'work']);
    expect(screen.getByTitle('Cancel: stop working this story; the rest of the project carries on')).toBeInTheDocument();
    expect(screen.getByTestId('claim-review')).toBeInTheDocument();
    expect(screen.queryByTitle('Delete this story')).toBeNull();
  });

  it('offers someone whose role does not hold work nothing to do with it', () => {
    asMember(claimed, ['see', 'message']);
    expect(screen.queryByTitle('Cancel: stop working this story; the rest of the project carries on')).toBeNull();
    expect(screen.queryByTestId('claim-review')).toBeNull();
    expect(screen.queryByTitle('Delete this story')).toBeNull();
  });
});
