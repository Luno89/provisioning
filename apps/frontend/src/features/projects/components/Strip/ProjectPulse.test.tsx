import { render, screen, fireEvent, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ProjectPulse } from './ProjectPulse'
import * as groveApi from '../../api/grove'
import * as releasesApi from '../../../releases/api/releases'

vi.mock('../../api/grove', async (orig) => ({
  ...(await orig<typeof groveApi>()),
  listBranches: vi.fn(), listLeaves: vi.fn(), getTreeRun: vi.fn(),
}))
vi.mock('../../../releases/api/releases', async (orig) => ({ ...(await orig<typeof releasesApi>()), listReleases: vi.fn() }))
const { cardsUnreads } = vi.hoisted(() => ({ cardsUnreads: [] as { what: string; error: unknown; retry: () => void }[] }))
vi.mock('../Workspace/useTreeCards', () => ({ useTreeCards: () => ({ count: 0, unreads: cardsUnreads }) }))

const failure = new Error('Request failed with status code 500')

const renderPulse = (props: { treeId?: string; projectId?: string }) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <ProjectPulse {...props} />
  </QueryClientProvider>,
)

beforeEach(() => {
  cardsUnreads.length = 0
  vi.mocked(groveApi.listBranches).mockResolvedValue([{ id: 'b1', title: 'Labels', treeId: 't1' }] as never)
  vi.mocked(groveApi.listLeaves).mockResolvedValue([{ id: 'l2', branchId: 'b1', title: 'The sandbox facts', status: 'pending', updatedAt: 'x' }] as never)
  vi.mocked(groveApi.getTreeRun).mockResolvedValue({ state: 'none' } as never)
  vi.mocked(releasesApi.listReleases).mockResolvedValue({
    releases: [{ id: 'r1', projectId: 'p1', commit: 'e5d23798aaaa', state: 'live', slot: 'a', startedAt: 'x', updatedAt: 'x' }],
    addresses: {},
  } as never)
})

describe('a project card\'s pulse when the Koala cannot read what it shows', () => {
  it('says it could not read the releases rather than that nothing is live, and says what is live once it answers again', async () => {
    vi.mocked(releasesApi.listReleases).mockRejectedValueOnce(failure)
    renderPulse({ projectId: 'p1' })
    const notice = await screen.findByRole('alert')
    expect(notice).toHaveTextContent('Koala could not read its releases: Request failed with status code 500')
    expect(screen.queryByText('Nothing live yet')).toBeNull()
    fireEvent.click(within(notice).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Live e5d23798')).toBeInTheDocument()
  })

  it.each([
    ['features', () => vi.mocked(groveApi.listBranches).mockRejectedValueOnce(failure)],
    ['stories', () => vi.mocked(groveApi.listLeaves).mockRejectedValueOnce(failure)],
    ['tree run', () => vi.mocked(groveApi.getTreeRun).mockRejectedValueOnce(failure)],
  ] as const)('says it could not read its %s rather than that no story is ready, and says what is once it answers again', async (what, fail) => {
    fail()
    renderPulse({ treeId: 't1' })
    const notice = await screen.findByRole('alert')
    expect(notice).toHaveTextContent(`Koala could not read its ${what}: Request failed with status code 500`)
    fireEvent.click(within(notice).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('1 story ready')).toBeInTheDocument()
  })

  it('says it could not read what waits on the person rather than that nothing does', async () => {
    cardsUnreads.push({ what: 'secret requests', error: failure, retry: () => undefined })
    renderPulse({ treeId: 't1' })
    expect(await screen.findByRole('alert')).toHaveTextContent('Koala could not read its secret requests: Request failed with status code 500')
  })
})
