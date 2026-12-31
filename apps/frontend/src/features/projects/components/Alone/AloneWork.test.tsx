import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AloneWork } from './AloneWork'
import * as groveApi from '../../api/grove'
import * as plansApi from '../../api/plans'
import * as cards from '../Workspace/useTreeCards'
import * as documentsApi from '../../../engine/api/documents'
import type { Leaf } from '../../lib/leaf-types'
import { useShellStore } from '../../../platform'

vi.mock('../../api/grove', async (orig) => ({ ...(await orig<typeof groveApi>()), getTreeRun: vi.fn(), makeTreeProject: vi.fn() }))
vi.mock('../../api/plans', async (orig) => ({ ...(await orig<typeof plansApi>()), approvePlan: vi.fn() }))
vi.mock('../../../engine/api/documents', async (orig) => ({ ...(await orig<typeof documentsApi>()), readDocument: vi.fn() }))
vi.mock('../Workspace/useTreeCards', () => ({ useTreeCards: vi.fn() }))
vi.mock('../Strip/ProjectStrip', () => ({ default: ({ treeId }: { treeId: string }) => <div data-testid="strip">{treeId}</div> }))
vi.mock('../LeafDetail', () => ({ default: ({ leaf }: { leaf: Leaf }) => <div data-testid="story">{leaf.title}</div> }))
vi.mock('../Board/StoryFeed', () => ({ StoryFeed: ({ leaf, startsOpen }: { leaf: Leaf; startsOpen?: boolean }) => <div data-testid="feed">{`${leaf.id} ${startsOpen ? 'open' : 'closed'}`}</div> }))

const tree = { id: 't1', name: 'Which queue?', goal: 'Which queue?\nWe have three.', createdAt: new Date().toISOString() }
const story = (over: Partial<Leaf> = {}): Leaf => ({ id: 'l1', branchId: 'b1', title: 'Which queue?', status: 'running', updatedAt: 't', ...over })
const written = story({ status: 'succeeded', verified: true, claim: { evidence: 'e', commit: 'abc', files: ['PLAN.md', 'paper.md', 'raw.csv'], at: '2026-12-29T10:00:00Z' } })
const onBoard = vi.fn()

const plansAre = (plans: unknown[], count = 0) => vi.mocked(cards.useTreeCards).mockReturnValue({ plans, count, unreads: [] } as never)

const show = (leaves: Leaf[]) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <AloneWork tree={tree} leaves={leaves} onBoard={onBoard} />
  </QueryClientProvider>,
)

beforeEach(() => {
  vi.clearAllMocks()
  useShellStore.getState().setUser({ id: 'ann', email: 'ann@example.com', permissions: { use: true } })
  plansAre([])
  vi.mocked(groveApi.getTreeRun).mockResolvedValue({ state: 'running', startedAt: 't' })
  vi.mocked(documentsApi.readDocument).mockResolvedValue({ content: '# The second queue', owner: 'ann', repo: 'tree-t1', ref: 'abc' } as never)
})

describe('the page of work without a project', () => {
  it('shows the whole question and Koala beginning, then its story being worked with what it is doing open', async () => {
    plansAre([{ id: 'p1', status: 'adopting' }])
    const beginning = show([])
    expect(await screen.findByTestId('alone-state')).toHaveTextContent('Koala is beginning')
    expect(screen.getByTestId('alone-question').textContent).toBe('Which queue?\nWe have three.')
    expect(screen.getByText('Asked just now')).toBeInTheDocument()
    expect(screen.queryByTestId('strip')).toBeNull()
    beginning.unmount()
    show([story()])
    await waitFor(() => expect(screen.getByTestId('alone-state')).toHaveTextContent('Koala is working on it'))
    expect(screen.getByTestId('strip')).toHaveTextContent('t1')
    expect(screen.getByTestId('feed')).toHaveTextContent('l1 open')
    expect(screen.queryByRole('region', { name: 'The result' })).toBeNull()
  })

  it('puts the document it wrote on the page once it is done, its other files beside it, and how it was worked folded away', async () => {
    show([written])
    const result = within(await screen.findByRole('region', { name: 'The result' }))
    await waitFor(() => expect(result.getByRole('heading', { name: 'The second queue' })).toBeInTheDocument())
    expect(documentsApi.readDocument).toHaveBeenCalledWith({ workspace: 'tree-t1', path: 'paper.md', at: 'abc', story: 'l1' })
    expect(result.getAllByRole('button').map((file) => file.textContent)).toEqual(['raw.csv'])
    fireEvent.click(result.getByRole('button', { name: 'raw.csv' }))
    const document = await screen.findByRole('complementary', { name: 'Document raw.csv' })
    fireEvent.click(within(document).getByRole('button', { name: 'Close document' }))
    expect(screen.queryByRole('complementary', { name: 'Document raw.csv' })).toBeNull()
    expect(screen.getByTestId('alone-state')).toHaveTextContent('Done')
    expect(screen.getByText('How it was worked').closest('details')).not.toHaveAttribute('open')
  })

  it('shows what it found when it wrote no document', async () => {
    show([{ ...written, claim: { evidence: 'e', at: 'x' }, findings: 'Use the **second**.' }])
    expect(await screen.findByRole('region', { name: 'The result' })).toHaveTextContent('Use the second.')
    expect(documentsApi.readDocument).not.toHaveBeenCalled()
  })

  it('says why Koala could not begin and begins again when asked', async () => {
    plansAre([{ id: 'p1', status: 'failed', reason: 'Gitea is down' }], 1)
    vi.mocked(plansApi.approvePlan).mockResolvedValue({} as never)
    show([])
    expect(await screen.findByTestId('alone-state')).toHaveTextContent('Koala could not begin: Gitea is down')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(plansApi.approvePlan).toHaveBeenCalledWith('p1'))
  })

  it('lists the stories of a plan with several, each opening on the board', async () => {
    show([story(), story({ id: 'l2', title: 'Compare them', status: 'pending' })])
    fireEvent.click(await screen.findByRole('button', { name: 'Compare them' }))
    expect(onBoard).toHaveBeenCalledWith({ branchId: 'b1', leafId: 'l2' })
    expect(screen.queryByTestId('story')).toBeNull()
  })

  it('makes it a project when its person asks, and says why when it could not', async () => {
    vi.mocked(groveApi.makeTreeProject).mockRejectedValueOnce(new Error('You already have 50 projects (limit 50).')).mockResolvedValue({ id: 't1' } as never)
    show([written])
    fireEvent.click(await screen.findByRole('button', { name: 'Make this a project' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('You already have 50 projects (limit 50).')
    fireEvent.click(screen.getByRole('button', { name: 'Make this a project' }))
    await waitFor(() => expect(groveApi.makeTreeProject).toHaveBeenCalledTimes(2))
  })

  it('says what it could not read instead of where the work stands', async () => {
    vi.mocked(groveApi.getTreeRun).mockRejectedValue(new Error('Request failed with status code 502'))
    show([story()])
    expect(await screen.findByText(/Koala could not read its run of Which queue\?: Request failed with status code 502/)).toBeInTheDocument()
    expect(screen.queryByTestId('alone-state')).toBeNull()
  })
})
