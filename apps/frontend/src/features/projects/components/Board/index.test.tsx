import { render, screen, fireEvent, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ProjectBoard } from './index'
import { useShellStore } from '../../../platform'
import * as groveApi from '../../api/grove'
import * as projectsApi from '../../api/projects'
import * as roomsApi from '../../api/project-channel'
import * as designsApi from '../../api/designs'
import * as storyReadsApi from '../../api/story-reads'
import { localWorkSourceFor, projectWorkSource, WorkSourceContext } from '../../lib/work-source'
import * as engineApi from '../../../engine/api/engine'
import * as releasesApi from '../../../releases/api/releases'
import { saysItCouldNotRead } from '../../../../test/read-failed'

vi.mock('../../api/grove', async (orig) => ({ ...(await orig<typeof groveApi>()), listTrees: vi.fn(), listBranches: vi.fn(), listLeaves: vi.fn(), orderFeatures: vi.fn(async () => undefined), orderStories: vi.fn(async () => undefined), getTreeRun: vi.fn(async () => ({ state: 'none' })), listTreeTypes: vi.fn(async () => []), addEpic: vi.fn(async () => ({ id: 'b9' })), addStory: vi.fn(async () => ({ id: 'l9' })), setStoryPoints: vi.fn(async () => undefined) }))
vi.mock('../../api/projects', async (orig) => ({ ...(await orig<typeof projectsApi>()), listProjects: vi.fn(), listProjectRuns: vi.fn(async () => []), turnPoints: vi.fn(async () => undefined) }))
vi.mock('../../api/story-reads', async (orig) => ({ ...(await orig<typeof storyReadsApi>()), getWorkedBy: vi.fn(async () => ({ kind: 'An API', agent: { slug: 'grower', name: 'Grower' }, procedure: { id: 'grows', name: 'Grows it' } })), listStoryEndings: vi.fn(async () => []) }))
vi.mock('../../api/designs', async (orig) => ({ ...(await orig<typeof designsApi>()), getDesigns: vi.fn(async () => []) }))
vi.mock('../../api/project-channel',async (orig) => ({ ...(await orig<typeof roomsApi>()), getProjectRooms: vi.fn(async () => ({ general: { id: 'channel-p1', title: 'general' }, chats: [] })) }))
vi.mock('../../../engine/api/engine', async (orig) => ({ ...(await orig<typeof engineApi>()), listTasks: vi.fn(async () => []), askKoalaIn: vi.fn(async () => ({ runId: 'r1' })) }))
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

  it('says what its plan is worked by, on whichever view of the board, and not on a story\'s own page', async () => {
    renderBoard({ treeId: 't1' })
    expect(await screen.findByTestId('worked-by')).toHaveTextContent('Worked by Grower with Grows it, the way An API is worked')
    expect(storyReadsApi.getWorkedBy).toHaveBeenCalledWith('t1')
    fireEvent.click(screen.getByRole('button', { name: 'Backlog' }))
    expect(screen.getByTestId('worked-by')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Board' }))
    fireEvent.click(await screen.findByRole('button', { name: /Module installs/ }))
    expect(screen.queryByTestId('worked-by')).toBeNull()
  })

  it('marks a story whose design waits for a yes and one built to an approved design, and no other', async () => {
    const design = (id: string, story: string, stands: 'waiting' | 'approved' | 'set-aside') => ({ id, title: 'Look', conversationId: 'c1', roomTitle: 'c1', story: { id: story, title: story, status: 'pending' }, stands, createdAt: 't', updatedAt: 't', options: [] })
    vi.mocked(designsApi.getDesigns).mockResolvedValueOnce([design('d1', 'l1', 'approved'), design('d2', 'l1', 'waiting'), design('d3', 'l2', 'waiting')])
    renderBoard({ treeId: 't1' })
    await waitFor(() => expect(screen.getAllByTestId('story-design').map((mark) => mark.textContent.trim())).toEqual(['design waits for a yes', 'design approved']))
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
    fireEvent.click(within(epic).getByRole('button', { name: 'Move “The field” up' }))
    await waitFor(() => expect(groveApi.orderFeatures).toHaveBeenLastCalledWith('t1', ['b1', 'b2']))
    await waitFor(() => expect(within(epic).getAllByTestId('feature-lane').map((lane) => lane.textContent?.slice(0, 9))).toEqual(['The field', 'The proof']))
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

  it('gives each card of a column with more than one a handle to drag it by, and still opens the one clicked', async () => {
    vi.mocked(groveApi.listLeaves).mockResolvedValue([
      { id: 'l1', branchId: 'b1', title: 'Module installs', status: 'pending', updatedAt: 't' },
      { id: 'l3', branchId: 'b1', title: 'Report prints', status: 'pending', updatedAt: 't' },
    ] as never)
    renderBoard({ treeId: 't1' })
    expect(await screen.findByRole('button', { name: 'Move “Module installs”' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Move “Report prints”' })).toBeInTheDocument()
    fireEvent.click(within(screen.getAllByTestId('story-card').find((card) => card.textContent?.includes('Report prints'))!).getByText('Report prints'))
    expect(screen.getByTestId('story-page')).toHaveTextContent('Report prints')
    expect(onOpen).toHaveBeenLastCalledWith({ branchId: 'b1', leafId: 'l3' })
  })
})

describe('the backlog, the epics and points beside the board', () => {
  const works = ['see', 'message', 'ask', 'work'] as const
  const counted = { ...shop, usesPoints: true, can: [...works] }

  const asCollaborator = (can: readonly string[]) => {
    useShellStore.getState().setUser({ id: 'bo', email: 'bo@example.com', permissions: { use: false } })
    const project = { ...counted, can }
    vi.mocked(projectsApi.listProjects).mockResolvedValue([project] as never)
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <WorkSourceContext.Provider value={projectWorkSource(localWorkSourceFor(false), project as never)}><Addressed treeId="t1" /></WorkSourceContext.Provider>
      </QueryClientProvider>,
    )
  }
  const view = async (name: string) => fireEvent.click(within(await screen.findByRole('group', { name: 'View' })).getByRole('button', { name }))

  beforeEach(() => {
    vi.mocked(projectsApi.turnPoints).mockClear()
    vi.mocked(groveApi.setStoryPoints).mockClear()
    vi.mocked(groveApi.addStory).mockClear()
    vi.mocked(groveApi.addEpic).mockClear()
    vi.mocked(engineApi.askKoalaIn).mockClear()
    vi.mocked(projectsApi.listProjects).mockResolvedValue([counted] as never)
    vi.mocked(groveApi.listBranches).mockResolvedValue([{ id: 'b1', title: 'Paperwork', treeId: 't1', priority: 0 }, { id: 'b2', title: 'Branding', treeId: 't1', priority: 1 }] as never)
    vi.mocked(groveApi.listLeaves).mockResolvedValue([
      { id: 'l1', branchId: 'b1', title: 'VAT number field', status: 'succeeded', verified: true, points: 3, updatedAt: 't' },
      { id: 'l2', branchId: 'b1', title: 'Delivery slip layout', status: 'running', points: 5, updatedAt: 't' },
      { id: 'l3', branchId: 'b1', title: 'Credit notes', status: 'pending', priority: 2, updatedAt: 't' },
      { id: 'l4', branchId: 'b1', title: 'Order notes', status: 'pending', priority: 1, points: 1, updatedAt: 't' },
      { id: 'l5', branchId: 'b2', title: 'Portal colours', status: 'pending', points: 2, updatedAt: 't' },
    ] as never)
  })

  it('says over every view how far the work is, and keeps the view while a story is opened and left', async () => {
    renderBoard({ treeId: 't1' })
    const summary = await screen.findByTestId('board-summary')
    expect(summary).toHaveTextContent('1 of 5 stories done, 1 being worked')
    expect(summary).toHaveTextContent('3 of 11 points done')
    expect(within(summary).getByRole('progressbar', { name: 'Stories done' })).toHaveAttribute('aria-valuenow', '20')
    await view('Backlog')
    expect(screen.queryByRole('region', { name: 'Delivery instructions' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Portal colours' }))
    expect(screen.getByTestId('story-page')).toHaveTextContent('Portal colours')
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('button', { name: 'Shop' }))
    expect(await screen.findByRole('region', { name: 'Backlog, in the order it will be worked' })).toBeInTheDocument()
  })

  it('lists what is under way and done, then the backlog in the order it is worked, each with its epic', async () => {
    renderBoard({ treeId: 't1' })
    await view('Backlog')
    const titles = (region: HTMLElement) => within(region).getAllByTestId('backlog-story').map((row) => row.textContent)
    expect(titles(screen.getByRole('region', { name: 'Now and done' }))).toEqual([expect.stringMatching(/Delivery slip layout.*Paperwork.*Being worked/), expect.stringMatching(/VAT number field.*Paperwork.*Done/)])
    const next = screen.getByRole('region', { name: 'Backlog, in the order it will be worked' })
    expect(titles(next)).toEqual([expect.stringMatching(/Order notes.*Paperwork.*Not started/), expect.stringMatching(/Credit notes.*Paperwork.*Not started/), expect.stringMatching(/Portal colours.*Branding.*Not started/)])
    expect(within(next).getByRole('button', { name: 'Move “Order notes”' })).toBeInTheDocument()
    expect(within(next).queryByRole('button', { name: 'Move “Portal colours”' })).toBeNull()
  })

  it('sets a story\'s points, takes them off when the box is emptied, and says why Koala refused a number', async () => {
    renderBoard({ treeId: 't1' })
    await view('Backlog')
    const enter = (title: string, value: string) => {
      const box = screen.getByRole('textbox', { name: `Points of “${title}”` })
      fireEvent.change(box, { target: { value } })
      fireEvent.blur(box)
    }
    enter('Credit notes', '8')
    await waitFor(() => expect(groveApi.setStoryPoints).toHaveBeenLastCalledWith('l3', 8))
    await userEvent.type(screen.getByRole('textbox', { name: 'Points of “Credit notes”' }), '{Control>}a{/Control}13{Enter}')
    await waitFor(() => expect(groveApi.setStoryPoints).toHaveBeenLastCalledWith('l3', 13))
    enter('Order notes', '')
    await waitFor(() => expect(groveApi.setStoryPoints).toHaveBeenLastCalledWith('l4', null))
    vi.mocked(groveApi.setStoryPoints).mockRejectedValueOnce(new Error('Points are a whole number from 0 to 100.'))
    enter('Portal colours', 'lots')
    expect(await screen.findByRole('alert')).toHaveTextContent('Points are a whole number from 0 to 100.')
    expect(groveApi.setStoryPoints).toHaveBeenLastCalledWith('l5', 'lots')
    vi.mocked(groveApi.setStoryPoints).mockClear()
    fireEvent.blur(screen.getByRole('textbox', { name: 'Points of “Delivery slip layout”' }))
    expect(groveApi.setStoryPoints).not.toHaveBeenCalled()
  })

  it('shows a story\'s points on its card and lets them be set on its page', async () => {
    renderBoard({ treeId: 't1' })
    const card = (await screen.findAllByTestId('story-card')).find((one) => one.textContent?.includes('Delivery slip layout'))!
    expect(within(card).getByText('5 points')).toBeInTheDocument()
    fireEvent.click(within(card).getByRole('button', { name: /Delivery slip layout/ }))
    expect(within(screen.getByTestId('story-page')).getByRole('textbox', { name: 'Points of “Delivery slip layout”' })).toHaveValue('5')
  })

  it('says nothing of points anywhere while the project uses none, and offers to turn them on', async () => {
    vi.mocked(projectsApi.listProjects).mockResolvedValue([{ ...counted, usesPoints: false }] as never)
    renderBoard({ treeId: 't1' })
    const main = await screen.findByTestId('board-main')
    for (const name of ['Board', 'Backlog', 'Epics']) {
      await view(name)
      expect(main.textContent?.replace('Turn points on', '')).not.toMatch(/point/i)
      expect(screen.queryByRole('textbox', { name: /Points of/ })).toBeNull()
    }
    fireEvent.click(screen.getByRole('button', { name: 'Turn points on' }))
    await waitFor(() => expect(projectsApi.turnPoints).toHaveBeenCalledWith('p1', true))
  })

  it('asks Koala in # general to estimate the stories with no points, and goes there', async () => {
    renderBoard({ treeId: 't1' })
    await view('Backlog')
    fireEvent.click(screen.getByRole('button', { name: 'Ask Koala to estimate what has no points' }))
    await waitFor(() => expect(onRoom).toHaveBeenCalledWith('general'))
    expect(engineApi.askKoalaIn).toHaveBeenCalledWith('channel-p1', expect.stringContaining('“Credit notes”'))
    expect(vi.mocked(engineApi.askKoalaIn).mock.calls[0]![1]).not.toContain('Order notes')
  })

  it('stays on the backlog and says why when Koala could not be asked', async () => {
    vi.mocked(engineApi.askKoalaIn).mockRejectedValueOnce(new Error('no model answers'))
    renderBoard({ treeId: 't1' })
    await view('Backlog')
    fireEvent.click(screen.getByRole('button', { name: 'Ask Koala to estimate what has no points' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('no model answers')
    expect(onRoom).not.toHaveBeenCalled()
  })

  it('adds a story to the epic picked, with what it is for, and keeps what was written when it is refused', async () => {
    renderBoard({ treeId: 't1' })
    await view('Backlog')
    const form = screen.getByRole('form', { name: 'Add a story' })
    fireEvent.change(within(form).getByRole('textbox', { name: 'Story' }), { target: { value: 'Stock report' } })
    fireEvent.change(within(form).getByRole('textbox', { name: 'What it is for' }), { target: { value: 'Weekly numbers' } })
    fireEvent.change(within(form).getByRole('combobox', { name: 'Epic' }), { target: { value: 'b2' } })
    vi.mocked(groveApi.addStory).mockRejectedValueOnce(new Error('Your role on this project does not let you work on its board and plans.'))
    fireEvent.submit(form)
    expect(await within(form).findByRole('alert')).toHaveTextContent('does not let you work on its board')
    expect(within(form).getByRole('textbox', { name: 'Story' })).toHaveValue('Stock report')
    fireEvent.submit(form)
    await waitFor(() => expect(within(form).getByRole('textbox', { name: 'Story' })).toHaveValue(''))
    expect(groveApi.addStory).toHaveBeenLastCalledWith('b2', { title: 'Stock report', body: 'Weekly numbers' })
  })

  it('shows each epic with its progress and its room, and makes a new one', async () => {
    renderBoard({ treeId: 't1' })
    await view('Epics')
    const paperwork = screen.getByRole('region', { name: 'Paperwork' })
    expect(paperwork).toHaveTextContent('1 of 4 stories done, 1 being worked · 3 of 9 points')
    expect(screen.getByRole('region', { name: 'Branding' })).toHaveTextContent('0 of 1 story done · 0 of 2 points')
    fireEvent.click(within(paperwork).getByRole('button', { name: 'Open its room' }))
    expect(onRoom).toHaveBeenLastCalledWith('feature-b1')
    const form = screen.getByRole('form', { name: 'New epic' })
    fireEvent.change(within(form).getByRole('textbox', { name: 'Epic' }), { target: { value: 'Reports' } })
    fireEvent.submit(form)
    await waitFor(() => expect(groveApi.addEpic).toHaveBeenCalledWith('t1', 'Reports'))
    await waitFor(() => expect(within(form).getByRole('textbox', { name: 'Epic' })).toHaveValue(''))
    fireEvent.click(within(paperwork).getByRole('button', { name: 'Paperwork' }))
    expect(screen.getByTestId('feature-page')).toHaveTextContent('Paperwork')
    expect(onOpen).toHaveBeenLastCalledWith({ branchId: 'b1' })
  })

  it('adds an epic to the plan picked when the project has several', async () => {
    vi.mocked(groveApi.listTrees).mockResolvedValue([tree, { id: 't2', name: 'Reporting', projectIds: ['p1'] }] as never)
    renderBoard({ projectId: 'p1' })
    await view('Epics')
    const form = within(screen.getByRole('form', { name: 'New epic' }))
    fireEvent.change(form.getByRole('combobox', { name: 'Plan' }), { target: { value: 't2' } })
    fireEvent.change(form.getByRole('textbox', { name: 'Epic' }), { target: { value: 'Weekly numbers' } })
    fireEvent.click(form.getByRole('button', { name: 'New epic' }))
    await waitFor(() => expect(groveApi.addEpic).toHaveBeenCalledWith('t2', 'Weekly numbers'))
  })

  it('lets a collaborator whose role works the board do all of it', async () => {
    asCollaborator(works)
    await view('Backlog')
    expect(screen.getByRole('form', { name: 'Add a story' })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Points of “Credit notes”' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ask Koala to estimate what has no points' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Turn points off' })).toBeInTheDocument()
  })

  it('shows a role that does not work the board the same three views with nothing to change on them', async () => {
    asCollaborator(['see', 'message'])
    await view('Backlog')
    expect(screen.getByText('5 points')).toBeInTheDocument()
    await view('Epics')
    await view('Backlog')
    expect(screen.queryByRole('form')).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('button', { name: /Move|Turn points|Ask Koala/ })).toBeNull()
  })
})
