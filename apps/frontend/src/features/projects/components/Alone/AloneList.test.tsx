import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AloneList } from './AloneList'
import * as groveApi from '../../api/grove'
import * as cards from '../Workspace/useTreeCards'

vi.mock('../../api/grove', async (orig) => ({ ...(await orig<typeof groveApi>()), getTreeRun: vi.fn(), listBranches: vi.fn(), listLeaves: vi.fn() }))
vi.mock('../Workspace/useTreeCards', () => ({ useTreeCards: vi.fn() }))

const now = new Date().toISOString()
const hourAgo = new Date(Date.now() - 3_600_000).toISOString()
const trees = [
  { id: 't1', name: 'Which queue?', createdAt: hourAgo },
  { id: 't2', name: 'Compare the caches', createdAt: now },
]
const onOpen = vi.fn()

const show = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <AloneList trees={trees} onOpen={onOpen} />
  </QueryClientProvider>,
)

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(cards.useTreeCards).mockReturnValue({ plans: [], count: 0, unreads: [] } as never)
  vi.mocked(groveApi.getTreeRun).mockResolvedValue({ state: 'running', startedAt: 't' })
  vi.mocked(groveApi.listBranches).mockResolvedValue([{ id: 'b1', title: 'Research paper', treeId: 't1' }, { id: 'b2', title: 'Research paper', treeId: 't2' }] as never)
  vi.mocked(groveApi.listLeaves).mockResolvedValue([
    { id: 'l1', branchId: 'b1', title: 'Which queue?', status: 'succeeded', verified: true, claim: { evidence: 'e', commit: 'abc', files: ['paper.md'], at: hourAgo }, updatedAt: hourAgo },
    { id: 'l2', branchId: 'b2', title: 'Compare the caches', status: 'running', updatedAt: now },
  ] as never)
})

describe('the list of work without a project', () => {
  it('keeps each question with where it stands, its result and when it was asked, the newest first, and opens the one picked', async () => {
    show()
    const list = within(screen.getByRole('region', { name: 'Work without a project' }))
    expect(list.getByText('What you asked Koala for yourself. Only you see it; any of it can be made a project.')).toBeInTheDocument()
    await waitFor(() => expect(list.getAllByRole('button').map((row) => row.textContent)).toEqual([
      'Compare the cachesAsked just nowKoala is working on it',
      'Which queue?Asked 1h ago · Result: paper.mdDone',
    ]))
    fireEvent.click(list.getByRole('button', { name: /Which queue/ }))
    expect(onOpen).toHaveBeenCalledWith('t1')
  })

  it('says it wrote its answer on the page when it made no document', async () => {
    vi.mocked(groveApi.listLeaves).mockResolvedValue([{ id: 'l1', branchId: 'b1', title: 'Which queue?', status: 'succeeded', verified: true, claim: { evidence: 'e', at: hourAgo }, findings: '## The second\nBecause.', updatedAt: hourAgo }] as never)
    show()
    expect(await screen.findByText('Asked 1h ago · Result: The second')).toBeInTheDocument()
  })

  it('says it could not read where the work stands', async () => {
    vi.mocked(groveApi.listLeaves).mockRejectedValue(new Error('Request failed with status code 502'))
    show()
    expect(await screen.findByRole('alert')).toHaveTextContent('Koala could not read its stories: Request failed with status code 502')
    expect(screen.getByRole('button', { name: /Which queue/ })).not.toHaveTextContent('Done')
  })
})
