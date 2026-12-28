import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import ProjectStrip from './ProjectStrip'
import { ProjectWork } from '../ProjectWork'
import { useShellStore } from '../../../platform'
import * as groveApi from '../../api/grove'
import * as projectsApi from '../../api/projects'
import * as releasesApi from '../../../releases/api/releases'
import * as modelsApi from '../../../models/api'
import * as agentsApi from '../../../machines/api'
import * as autoModeApi from '../../../engine/api/auto-mode'
import { unreadOf } from '../../../../shared/lib/unread'

vi.mock('../../api/grove', async (orig) => ({
  ...(await orig<typeof groveApi>()),
  listTrees: vi.fn(), listBranches: vi.fn(), listLeaves: vi.fn(), getTreeRun: vi.fn(), getTreeModels: vi.fn(), runTree: vi.fn(), stopTreeRun: vi.fn(async () => ({ state: 'none' })),
}))
vi.mock('../../api/projects', async (orig) => ({ ...(await orig<typeof projectsApi>()), listProjects: vi.fn(), listProjectRuns: vi.fn(async () => []) }))
vi.mock('../../../releases/api/releases', async (orig) => ({ ...(await orig<typeof releasesApi>()), listReleases: vi.fn() }))
vi.mock('../../../models/api', async (orig) => ({ ...(await orig<typeof modelsApi>()), listModels: vi.fn(async () => []) }))
const { machines } = vi.hoisted(() => ({ machines: { read: { data: [] as unknown, isError: false, error: null as unknown, dataUpdatedAt: 0, refetch: async (): Promise<unknown> => undefined } } }))
vi.mock('../../../machines/api', async (orig) => ({
  ...(await orig<typeof agentsApi>()),
  useMachineChoiceLabels: (ids: readonly string[]) => {
    const asked = ids.some((id) => id.startsWith('machine:'))
    return {
      labelOf: (id: string) => (machines.read.data && id.startsWith('machine:') ? 'Antigravity · Desk' : undefined),
      unread: asked ? unreadOf({ machines: machines.read }) : undefined,
    }
  },
}))
vi.mock('../../../engine/api/auto-mode', async (orig) => ({ ...(await orig<typeof autoModeApi>()), setTreeAutoMode: vi.fn(async () => true) }))
const { cardsUnreads } = vi.hoisted(() => ({ cardsUnreads: [] as { what: string; error: unknown; retry: () => void }[] }))
vi.mock('../Workspace/useTreeCards', () => ({ useTreeCards: () => ({ open: [], waiting: [], pending: [], asking: [], count: 0, unreads: cardsUnreads }) }))
vi.mock('../Workspace/TreeProposalsPanel', () => ({ TreeProposalsPanel: () => null }))
vi.mock('../Workspace/TreeModels', () => ({ TreeModels: ({ treeId }: { treeId: string }) => <div data-testid="tree-models">{treeId}</div> }))
vi.mock('../../../releases/components/ReleasesPanel', () => ({ Decision: ({ release }: { release: { commit: string } }) => <div data-testid="decision">{release.commit}</div> }))
vi.mock('../../../releases/components/OpenApp', () => ({ OpenApp: () => <span>Open app</span> }))
vi.mock('../../../releases/components/SignInReveal', () => ({ SignInReveal: () => <span>Show sign-in</span> }))

const shop = { id: 'p1', name: 'Shop', giteaOwner: 'o', giteaRepo: 'r', can: ['see-builds', 'build', 'promote'] }
const tree = { id: 't1', name: 'Delivery Labels', projectIds: ['p1'], autoMode: true }
const asking: groveApi.TreeRunStatus = { state: 'running', startedAt: '2026-10-19T15:00:00Z', asking: [{ runId: 'r9', callId: 'c1', tool: 'delete_file', message: 'May I delete the old labels?' }] }

const renderStrip = (channel?: { open: boolean; onToggle: () => void }) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <ProjectWork treeId="t1">
      <ProjectStrip treeId="t1" {...(channel ? { channel } : {})} />
    </ProjectWork>
  </QueryClientProvider>,
)

const stripAsking = async (): Promise<HTMLElement> => {
  vi.mocked(releasesApi.listReleases).mockResolvedValue({ releases: [], addresses: {} } as never)
  vi.mocked(groveApi.getTreeRun).mockResolvedValue(asking)
  renderStrip()
  return screen.findByTestId('project-strip')
}

const stopTheRun = (strip: HTMLElement): void => {
  vi.mocked(groveApi.getTreeRun).mockResolvedValue({ state: 'finished', startedAt: 'x', result: { outcome: 'stopped', awaitingReview: [] } } as never)
  fireEvent.click(within(strip).getByRole('button', { name: 'Stop' }))
}

beforeEach(() => {
  cardsUnreads.length = 0
  machines.read = { data: [], isError: false, error: null, dataUpdatedAt: 1, refetch: async () => undefined }
  useShellStore.getState().setUser({ id: 'ann', email: 'ann@example.com', permissions: { use: true } })
  vi.mocked(groveApi.listTrees).mockResolvedValue([tree] as never)
  vi.mocked(groveApi.listBranches).mockResolvedValue([{ id: 'b1', title: 'Labels', treeId: 't1' }] as never)
  vi.mocked(groveApi.listLeaves).mockResolvedValue([
    { id: 'l1', branchId: 'b1', title: 'The barcode on each label', status: 'running', updatedAt: 'x' },
    { id: 'l2', branchId: 'b1', title: 'The sandbox facts', status: 'pending', updatedAt: 'x' },
  ] as never)
  vi.mocked(projectsApi.listProjects).mockResolvedValue([shop] as never)
  vi.mocked(groveApi.getTreeRun).mockResolvedValue({ state: 'running', startedAt: '2026-10-19T15:00:00Z' })
  vi.mocked(groveApi.getTreeModels).mockResolvedValue([
    { agent: 'executor', name: 'Executor', own: { modelId: 'tabby' }, chosen: { modelId: 'machine:desk:antigravity' } },
    { agent: 'judge', name: 'Judge', own: { modelId: 'tabby' } },
  ])
  vi.mocked(releasesApi.listReleases).mockResolvedValue({
    releases: [
      { id: 'r1', projectId: 'p1', commit: 'e5d23798aaaa', state: 'live', slot: 'a', startedAt: '2026-10-14T00:00:00Z', updatedAt: '2026-10-14T00:00:00Z' },
      { id: 'r2', projectId: 'p1', commit: 'da775aecbbbb', state: 'preview', slot: 'b', startedAt: '2026-10-18T00:00:00Z', updatedAt: '2026-10-18T00:00:00Z' },
    ],
    addresses: {},
  } as never)
})

afterEach(() => {
  localStorage.clear()
  vi.mocked(groveApi.stopTreeRun).mockClear()
})

describe('the strip across the top of a project', () => {
  it('says what is live, what is being worked with a way to stop it, what each agent runs on, and the preview waiting on the person', async () => {
    renderStrip()
    const strip = await screen.findByTestId('project-strip')
    expect(await within(strip).findByRole('heading', { name: 'Shop' })).toBeInTheDocument()
    expect(await within(strip).findByTestId('strip-live')).toHaveTextContent('Live e5d23798')
    expect(await within(strip).findByText('Working on “The barcode on each label”')).toBeInTheDocument()
    expect(within(strip).getByRole('button', { name: 'Stop' })).toBeInTheDocument()
    const runsOn = await within(strip).findByTestId('strip-runs-on')
    expect(runsOn).toHaveTextContent('Executor on Antigravity · Desk · the rest on their own')
    expect(await within(strip).findByTestId('decision')).toHaveTextContent('da775aec')
    expect(strip.querySelector('[data-waiting]')).not.toBeNull()

    fireEvent.click(runsOn)
    expect(await screen.findByTestId('tree-models')).toHaveTextContent('t1')
    expect(screen.getByRole('checkbox', { name: 'Auto mode' })).toBeInTheDocument()
  })

  it('shows someone whose role sees the builds what is live, and leaves the preview\'s decision to whoever may put it live', async () => {
    vi.mocked(projectsApi.listProjects).mockResolvedValue([{ ...shop, can: ['see', 'see-builds'] }] as never)
    renderStrip()
    const strip = await screen.findByTestId('project-strip')
    expect(await within(strip).findByTestId('strip-live')).toHaveTextContent('Live e5d23798')
    expect(within(strip).queryByTestId('decision')).toBeNull()
    expect(strip.querySelector('[data-waiting]')).toBeNull()
  })

  it('offers someone on the project whose role holds work to work the ready stories, and someone whose role does not only whether they are worked', async () => {
    useShellStore.getState().setUser({ id: 'bo', email: 'bo@example.com', permissions: {} })
    vi.mocked(groveApi.getTreeRun).mockResolvedValue({ state: 'finished', startedAt: 'x', result: { outcome: 'stopped', awaitingReview: [] } } as never)
    vi.mocked(projectsApi.listProjects).mockResolvedValue([{ ...shop, can: ['see', 'work'] }] as never)
    const working = renderStrip()
    expect(await screen.findByRole('button', { name: /Work them/ })).toBeInTheDocument()
    expect(screen.queryByTestId('strip-runs-on')).toBeNull()
    working.unmount()
    vi.mocked(projectsApi.listProjects).mockResolvedValue([{ ...shop, can: ['see', 'message'] }] as never)
    renderStrip()
    expect(await screen.findByText('You stopped the last run · 1 story is ready')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Work them/ })).toBeNull()
  })

  it('offers to work the ready stories when nothing runs, has nothing waiting when nothing does, and toggles the chat', async () => {
    vi.mocked(groveApi.getTreeRun).mockResolvedValue({ state: 'finished', startedAt: 'x', result: { outcome: 'stopped', awaitingReview: [] } } as never)
    vi.mocked(releasesApi.listReleases).mockResolvedValue({ releases: [], addresses: {} } as never)
    const onToggle = vi.fn()
    renderStrip({ open: true, onToggle })
    expect(await screen.findByText('You stopped the last run · 1 story is ready')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Work them/ })).toBeInTheDocument()
    expect(screen.getByTestId('project-strip').querySelector('[data-waiting]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Hide the channel/ }))
    expect(onToggle).toHaveBeenCalled()
  })

  it('stops the run when asked, and then neither shows it working nor waits on what it was asking', async () => {
    const strip = await stripAsking()
    expect(await within(strip).findByTestId('tree-asks')).toHaveTextContent('May I delete the old labels?')
    expect(strip.querySelector('[data-waiting]')).not.toBeNull()

    stopTheRun(strip)

    expect(await within(strip).findByText('You stopped the last run · 1 story is ready')).toBeInTheDocument()
    expect(vi.mocked(groveApi.stopTreeRun).mock.calls).toEqual([['t1']])
    expect(screen.queryByTestId('tree-asks')).toBeNull()
    expect(strip.querySelector('[data-waiting]')).toBeNull()
  })

  it('names the tree that waits and counts what its run asks, when the project has several, leaving out the one that asks nothing', async () => {
    vi.mocked(releasesApi.listReleases).mockResolvedValue({ releases: [], addresses: {} } as never)
    vi.mocked(groveApi.listTrees).mockResolvedValue([tree, { id: 't2', name: 'Returns', projectIds: ['p1'], autoMode: true }] as never)
    const two = asking.state === 'running' ? { ...asking, asking: [...asking.asking!, { runId: 'r9', callId: 'c2', tool: 'delete_file', message: 'And the old returns?' }] } : asking
    vi.mocked(groveApi.getTreeRun).mockImplementation(async (id) => (id === 't1' ? two : { state: 'none' }))
    renderStrip()
    const strip = await screen.findByTestId('project-strip')
    expect(await within(strip).findByText('Returns: Not run yet')).toBeInTheDocument()
    const waiting = await within(strip).findAllByTestId('strip-waiting-tree')
    expect(waiting).toHaveLength(1)
    expect(within(waiting[0]!).getByText('Delivery Labels')).toBeInTheDocument()
    expect(Array.from(strip.querySelectorAll('[data-waiting]'),(count) => count.getAttribute('data-waiting'))).toEqual(['2'])
  })

  it('counts nothing as waiting on a tree that runs without asking', async () => {
    vi.mocked(releasesApi.listReleases).mockResolvedValue({ releases: [], addresses: {} } as never)
    renderStrip()
    const strip = await screen.findByTestId('project-strip')
    expect(await within(strip).findByText('Working on “The barcode on each label”')).toBeInTheDocument()
    expect(within(strip).queryByTestId('strip-waiting-tree')).toBeNull()
    expect(strip.querySelector('[data-waiting]')).toBeNull()
  })

  it('still says something waits while it is folded away, until the run that asked is stopped', async () => {
    const strip = await stripAsking()
    await within(strip).findByTestId('tree-asks')
    fireEvent.click(within(strip).getByRole('button', { name: 'Waiting on you' }))
    expect(screen.queryByTestId('tree-asks')).toBeNull()
    expect(strip.querySelector('[data-waiting]')).not.toBeNull()

    stopTheRun(strip)
    await waitFor(() => expect(strip.querySelector('[data-waiting]')).toBeNull())
  })
})

describe('the strip when the Koala cannot read what it shows', () => {
  const failure = new Error('Request failed with status code 500')

  it('says it could not read the releases rather than that nothing is live, and shows what is live once it answers again', async () => {
    vi.mocked(releasesApi.listReleases).mockRejectedValueOnce(failure)
    renderStrip()
    const strip = await screen.findByTestId('project-strip')
    const notices = await within(strip).findAllByRole('alert')
    expect(notices[0]).toHaveTextContent('Koala could not read its releases: Request failed with status code 500')
    expect(within(strip).queryByText('Nothing live yet')).toBeNull()
    for (const notice of notices) fireEvent.click(within(notice).getByRole('button', { name: 'Try again' }))
    expect(await within(strip).findByTestId('strip-live')).toHaveTextContent('Live e5d23798')
  })

  it('says it could not read the builds rather than leaving out what is releasing', async () => {
    vi.mocked(projectsApi.listProjectRuns).mockRejectedValueOnce(failure)
    renderStrip()
    expect(await within(await screen.findByTestId('project-strip')).findByRole('alert')).toHaveTextContent('Koala could not read its builds: Request failed with status code 500')
  })

  it('says it could not read whether the tree runs rather than leaving it out', async () => {
    vi.mocked(groveApi.getTreeRun).mockRejectedValue(failure)
    renderStrip()
    expect((await screen.findAllByRole('alert')).map((notice) => notice.textContent)).toContain('Koala could not read its run of Delivery Labels: Request failed with status code 500Try again')
  })

  it('says it could not read what each agent runs on rather than leaving it out', async () => {
    vi.mocked(groveApi.getTreeModels).mockRejectedValueOnce(failure)
    renderStrip()
    expect(await screen.findByRole('alert')).toHaveTextContent('Koala could not read its agents\' models: Request failed with status code 500')
  })

  it('says it could not read the machines an agent was put on rather than naming it by its id, asking only for the machines the tree\'s agents use', async () => {
    const refetch = vi.fn(async () => undefined)
    machines.read = { data: undefined, isError: true, error: failure, dataUpdatedAt: 0, refetch }
    renderStrip()
    const notice = await within(await screen.findByTestId('project-strip')).findByRole('alert')
    expect(notice).toHaveTextContent('Koala could not read its machines: Request failed with status code 500')
    expect(screen.queryByTestId('strip-runs-on')).toBeNull()
    fireEvent.click(within(notice).getByRole('button', { name: 'Try again' }))
    expect(refetch).toHaveBeenCalled()
  })

  it('keeps what each agent runs on when the machines could not be refreshed, and says since when', async () => {
    machines.read = { data: [], isError: true, error: failure, dataUpdatedAt: Date.now(), refetch: vi.fn(async () => undefined) }
    renderStrip()
    const strip = await screen.findByTestId('project-strip')
    expect(await within(strip).findByTestId('strip-runs-on')).toHaveTextContent('Antigravity · Desk')
    expect(within(strip).getByRole('alert')).toHaveTextContent(/^Koala has not been able to refresh its machines since .+, so what is shown may be out of date: Request failed with status code 500/)
  })

  it('opens what waits on the person when whether the tree asks anything could not be read, saying so there', async () => {
    vi.mocked(releasesApi.listReleases).mockResolvedValue({ releases: [], addresses: {} } as never)
    vi.mocked(groveApi.getTreeRun).mockRejectedValue(failure)
    renderStrip()
    const strip = await screen.findByTestId('project-strip')
    const waiting = await within(strip).findByTestId('strip-waiting-tree')
    expect(within(waiting).getByRole('alert')).toHaveTextContent('Koala could not read its run of Delivery Labels: Request failed with status code 500')
    expect(strip.querySelector('[data-waiting]')).not.toBeNull()
  })

  it('shows what the run is asking once Try again beside what waits reads it', async () => {
    vi.mocked(releasesApi.listReleases).mockResolvedValue({ releases: [], addresses: {} } as never)
    vi.mocked(groveApi.getTreeRun).mockRejectedValue(failure)
    renderStrip()
    const waiting = await screen.findByTestId('strip-waiting-tree')
    vi.mocked(groveApi.getTreeRun).mockResolvedValue(asking)
    fireEvent.click(within(waiting).getByRole('button', { name: 'Try again' }))
    expect(await within(await screen.findByTestId('tree-asks')).findByText(/May I delete the old labels\?/)).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('opens what waits on the person when what waits could not be read', async () => {
    vi.mocked(releasesApi.listReleases).mockResolvedValue({ releases: [], addresses: {} } as never)
    cardsUnreads.push({ what: 'secret requests', error: failure, retry: () => undefined })
    renderStrip()
    const strip = await screen.findByTestId('project-strip')
    expect(await within(strip).findByTestId('strip-waiting-tree')).toBeInTheDocument()
    expect(strip.querySelector('[data-waiting]')).not.toBeNull()
  })
})
