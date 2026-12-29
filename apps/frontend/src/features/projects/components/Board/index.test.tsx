import { render, screen, fireEvent, within, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ProjectBoard } from './index'
import { useShellStore } from '../../../platform'
import * as groveApi from '../../api/grove'
import * as projectsApi from '../../api/projects'
import * as engineApi from '../../../engine/api/engine'
import * as releasesApi from '../../../releases/api/releases'
import { saysItCouldNotRead } from '../../../../test/read-failed'

vi.mock('../../api/grove', async (orig) => ({ ...(await orig<typeof groveApi>()), listTrees: vi.fn(), listBranches: vi.fn(), listLeaves: vi.fn(), orderFeatures: vi.fn(async () => undefined), orderStories: vi.fn(async () => undefined), getTreeRun: vi.fn(async () => ({ state: 'none' })), listTreeTypes: vi.fn(async () => []) }))
vi.mock('../../api/projects', async (orig) => ({ ...(await orig<typeof projectsApi>()), listProjects: vi.fn(), listProjectRuns: vi.fn(async () => []) }))
vi.mock('../../../engine/api/engine', async (orig) => ({ ...(await orig<typeof engineApi>()), listTasks: vi.fn(async () => []) }))
vi.mock('../../../releases/api/releases', async (orig) => ({ ...(await orig<typeof releasesApi>()), listReleases: vi.fn(async () => ({ releases: [], addresses: {} })) }))
vi.mock('../Workspace/ProjectChannel', () => ({ ProjectChannel: ({ projectId }: { projectId: string }) => <div data-testid="channel">{projectId}</div> }))
vi.mock('../Workspace/TreeProposalsPanel', () => ({ TreeProposalsPanel: () => null }))
vi.mock('../LeafDetail', () => ({ default: ({ leaf }: { leaf: { title: string } }) => <div data-testid="leaf-detail">{leaf.title}</div> }))
vi.mock('./ItemChat', () => ({ ItemChat: ({ kind, id }: { kind: string; id: string }) => <div data-testid="item-chat">{`${kind} ${id}`}</div> }))

const shop = { id: 'p1', name: 'Shop', giteaOwner: 'o', giteaRepo: 'r', can: ['see-builds', 'build'] }
const tree = { id: 't1', name: 'Delivery instructions', projectIds: ['p1'] }

type Place = { branchId?: string | undefined; leafId?: string | undefined }
const onOpen = vi.fn<(place: Place) => void>()
const onRoom = vi.fn<(room: string) => void>()

function Addressed({ treeId, projectId, ...first }: { treeId?: string; projectId?: string } & Place) {
  const [at, setAt] = useState<Place>(first)
  return <ProjectBoard treeId={treeId} projectId={projectId} branchId={at.branchId} leafId={at.leafId} onOpen={(place) => { onOpen(place); setAt(place) }} onRoom={onRoom} />
}

const renderBoard = (props: Parameters<typeof Addressed>[0]) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <Addressed {...props} />
  </QueryClientProvider>,
)

beforeEach(() => {
  onOpen.mockClear()
  onRoom.mockClear()
  localStorage.clear()
  useShellStore.getState().setUser({ id: 'ann', email: 'ann@example.com', permissions: { use: true } })
  vi.mocked(groveApi.listTrees).mockResolvedValue([tree] as never)
  vi.mocked(groveApi.listBranches).mockResolvedValue([{ id: 'b1', title: 'The field', treeId: 't1' }] as never)
  vi.mocked(groveApi.listLeaves).mockResolvedValue([
    { id: 'l1', branchId: 'b1', title: 'Module installs', status: 'succeeded', verified: true, updatedAt: '2026-10-09T00:00:00Z' },
    { id: 'l2', branchId: 'b1', title: 'Browser spec', status: 'running', updatedAt: '2026-10-09T00:00:00Z' },
  ] as never)
  vi.mocked(projectsApi.listProjects).mockResolvedValue([shop] as never)
})

describe('a project\'s board', () => {
  it('shows its epic with each feature\'s stories in their columns, and no chat beside it: the talk is its own tab', async () => {
    renderBoard({ treeId: 't1' })
    const epic = await screen.findByRole('region', { name: 'Delivery instructions' })
    const lane = await within(epic).findByRole('row', { name: /The field/ })
    expect(within(lane).getAllByTestId('story-card').map((card) => card.textContent)).toEqual([
      expect.stringContaining('Browser spec'),
      expect.stringContaining('Module installs'),
    ])
    expect(screen.queryByTestId('channel')).toBeNull()
    expect(screen.queryByRole('tablist', { name: 'Chat' })).toBeNull()
  })

  it('shows a story that went live as live to whoever\'s role sees the project\'s builds', async () => {
    vi.mocked(groveApi.listLeaves).mockResolvedValue([
      { id: 'l1', branchId: 'b1', title: 'Module installs', status: 'succeeded', verified: true, landed: { at: '2026-10-09T09:30:00Z', outcome: 'merged' }, updatedAt: '2026-10-09T00:00:00Z' },
    ] as never)
    vi.mocked(releasesApi.listReleases).mockResolvedValue({ releases: [{ id: 'r1', projectId: 'p1', commit: 'e5d23798', state: 'live', slot: 'a', startedAt: '2026-10-09T10:00:00Z', updatedAt: '2026-10-09T10:00:00Z' }], addresses: {} } as never)
    vi.mocked(projectsApi.listProjects).mockResolvedValue([{ ...shop, can: ['see', 'see-builds'] }] as never)
    renderBoard({ treeId: 't1' })
    const card = await screen.findByTestId('story-card')
    expect(await within(card).findByText('live')).toBeInTheDocument()
  })

  it('tells the person how a story still to be worked gets worked, and says nothing of it on one that is done', async () => {
    renderBoard({ treeId: 't1' })
    fireEvent.click(await screen.findByRole('button', { name: /Browser spec/ }))
    expect(screen.getByTestId('story-run-tree')).toHaveTextContent('Ready stories are worked in the order you set on the board, with Work them at the top of the page.')
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByText('Delivery instructions'))
    fireEvent.click(await screen.findByRole('button', { name: /Module installs/ }))
    expect(screen.queryByTestId('story-run-tree')).not.toBeInTheDocument()
  })

  it('opens a story as its own page at its own address with breadcrumbs, leads to its room, and goes back to the board from them', async () => {
    renderBoard({ treeId: 't1' })
    fireEvent.click(await screen.findByRole('button', { name: /Module installs/ }))
    expect(screen.getByTestId('story-page')).toHaveTextContent('Module installs')
    expect(screen.queryByRole('region', { name: 'Delivery instructions' })).not.toBeInTheDocument()
    const crumbs = screen.getByRole('navigation', { name: 'Breadcrumb' })
    expect(within(crumbs).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Shop', 'Delivery instructions', 'The field', 'Module installs'])
    expect(within(crumbs).getByText('Module installs')).toHaveAttribute('aria-current', 'page')
    expect(onOpen).toHaveBeenLastCalledWith({ branchId: 'b1', leafId: 'l1' })
    expect(screen.queryByTestId('item-chat')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Open its room' }))
    expect(onRoom).toHaveBeenLastCalledWith('story-l1')
    fireEvent.click(within(crumbs).getByRole('button', { name: 'Shop' }))
    expect(await screen.findByRole('region', { name: 'Delivery instructions' })).toBeInTheDocument()
    expect(onOpen).toHaveBeenLastCalledWith({})
  })

  it('opens on a story a link pointed at', async () => {
    renderBoard({ treeId: 't1', branchId: 'b1', leafId: 'l2' })
    expect(await screen.findByTestId('leaf-detail')).toHaveTextContent('Browser spec')
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('keeps a link to a story where it is while the board is still loading it', async () => {
    const leaves = await groveApi.listLeaves()
    let release = () => {}
    vi.mocked(groveApi.listLeaves).mockImplementation(() => new Promise((resolve) => { release = () => resolve(leaves) }))
    renderBoard({ treeId: 't1', branchId: 'b1', leafId: 'l2' })
    await waitFor(() => expect(groveApi.listTrees).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.getByRole('status')).toHaveTextContent('Opening the story…')
    expect(screen.queryByText('This story is no longer on the board.')).not.toBeInTheDocument()
    release()
    expect(await screen.findByTestId('story-page')).toHaveTextContent('Browser spec')
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('offers to plan the work of a project that has none yet, in the project\'s talk', async () => {
    vi.mocked(groveApi.listTrees).mockResolvedValue([] as never)
    renderBoard({ projectId: 'p1' })
    fireEvent.click(await screen.findByRole('button', { name: 'Plan it in the talk' }))
    expect(onRoom).toHaveBeenLastCalledWith('general')
  })

  it('opens a feature as its own page with only its stories, and a story from there', async () => {
    renderBoard({ treeId: 't1' })
    fireEvent.click(await screen.findByRole('button', { name: 'The field' }))
    const page = screen.getByTestId('feature-page')
    expect(within(page).getByRole('heading', { name: 'The field' })).toBeInTheDocument()
    expect(within(page).getByText('2 stories · 1 verified · 0 failed')).toBeInTheDocument()
    expect(within(page).getAllByTestId('story-card')).toHaveLength(2)
    expect(onOpen).toHaveBeenLastCalledWith({ branchId: 'b1' })
    fireEvent.click(within(page).getByRole('button', { name: 'Open its room' }))
    expect(onRoom).toHaveBeenLastCalledWith('feature-b1')
    fireEvent.click(within(page).getByRole('button', { name: /Browser spec/ }))
    expect(screen.getByTestId('story-page')).toHaveTextContent('Browser spec')
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('button', { name: 'The field' }))
    expect(screen.getByTestId('feature-page')).toBeInTheDocument()
  })

  it('moves a feature down the board and saves the new order of the epic\'s features', async () => {
    let branches = [{ id: 'b1', title: 'The field', treeId: 't1', priority: 0 }, { id: 'b2', title: 'The proof', treeId: 't1', priority: 1 }]
    vi.mocked(groveApi.listBranches).mockImplementation(async () => branches as never)
    vi.mocked(groveApi.orderFeatures).mockImplementation(async (_treeId, order) => { branches = branches.map((branch) => ({ ...branch, priority: order.indexOf(branch.id) })) })
    renderBoard({ treeId: 't1' })
    const epic = await screen.findByRole('region', { name: 'Delivery instructions' })
    await within(epic).findByRole('row', { name: /The proof/ })
    expect(within(epic).getByRole('button', { name: 'Move “The field” up' })).toBeDisabled()
    fireEvent.click(within(epic).getByRole('button', { name: 'Move “The field” down' }))
    await waitFor(() => expect(groveApi.orderFeatures).toHaveBeenCalledWith('t1', ['b2', 'b1']))
    await waitFor(() => expect(within(epic).getAllByTestId('feature-lane').map((lane) => lane.textContent?.slice(0, 9))).toEqual(['The proof', 'The field']))
  })

  it('says the Koala could not read the projects, and shows the board once the person tries again and it answers', async () => {
    vi.mocked(projectsApi.listProjects).mockRejectedValueOnce(new Error('Request failed with status code 500'))
    renderBoard({ projectId: 'p1' })
    const failure = await screen.findByRole('alert')
    expect(failure).toHaveTextContent('Koala could not read its projects: Request failed with status code 500')
    expect(screen.queryByRole('status')).toBeNull()
    fireEvent.click(within(failure).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('region', { name: 'Delivery instructions' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each([
    ['releases', () => vi.mocked(releasesApi.listReleases).mockRejectedValueOnce(new Error('Request failed with status code 502'))],
    ['builds', () => vi.mocked(projectsApi.listProjectRuns).mockRejectedValueOnce(new Error('Request failed with status code 502'))],
    ['tasks', () => vi.mocked(engineApi.listTasks).mockRejectedValueOnce(new Error('Request failed with status code 502'))],
    ['trees\' runs', () => vi.mocked(groveApi.getTreeRun).mockRejectedValueOnce(new Error('Request failed with status code 502'))],
  ] as const)('says it could not read the %s the cards are marked from, rather than marking none, and stops once Koala answers', async (what, fail) => {
    fail()
    renderBoard({ treeId: 't1' })
    expect(await screen.findByRole('region', { name: 'Delivery instructions' })).toBeInTheDocument()
    await saysItCouldNotRead(what, 'Request failed with status code 502', () => screen.findAllByTestId('story-card'))
  })

  it('says the Koala could not read the stories rather than calling an open story gone', async () => {
    vi.mocked(groveApi.listLeaves).mockRejectedValueOnce(new Error('Request failed with status code 502'))
    renderBoard({ treeId: 't1', branchId: 'b1', leafId: 'l1' })
    expect(await screen.findByRole('alert')).toHaveTextContent('Koala could not read its stories: Request failed with status code 502')
    expect(screen.queryByText('This story is no longer on the board.')).toBeNull()
  })

  it('gives each card of a column with more than one a handle to drag it by', async () => {
    vi.mocked(groveApi.listLeaves).mockResolvedValue([
      { id: 'l1', branchId: 'b1', title: 'Module installs', status: 'pending', updatedAt: 't' },
      { id: 'l3', branchId: 'b1', title: 'Report prints', status: 'pending', updatedAt: 't' },
    ] as never)
    renderBoard({ treeId: 't1' })
    expect(await screen.findByRole('button', { name: 'Move “Module installs”' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Move “Report prints”' })).toBeInTheDocument()
  })
})
