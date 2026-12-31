import { render, screen, fireEvent, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { ProjectPage } from './ProjectPage'
import * as groveApi from '../api/grove'
import * as projectsApi from '../api/projects'
import * as peopleApi from '../api/people'
import { useShellStore } from '../../platform'
import { useTypingStore } from '../stores/typing'
import { connectionFollowers, saidNow, socketHandlers } from '../../../test/socket-events'
import { useDeletionsStore } from '../stores/deletions'
import type { ProjectAt } from '../lib/project-place'
import { saysItCouldNotRead } from '../../../test/read-failed'

vi.mock('../../platform/stores/socket', () => import('../../../test/socket-events'))
vi.mock('../api/grove', async (orig) => ({ ...(await orig<typeof groveApi>()), listTrees: vi.fn(), listBranches: vi.fn(async () => []), listLeaves: vi.fn(async () => []) }))
vi.mock('../api/projects', async (orig) => ({ ...(await orig<typeof projectsApi>()), listProjects: vi.fn() }))
vi.mock('../api/people', async (orig) => ({ ...(await orig<typeof peopleApi>()), listProjectMembers: vi.fn(async () => ({ owner: { personId: 'ann', email: 'ann@example.com', here: true as const }, members: [] })) }))

const scoped = ({ treeId, projectId }: { treeId?: string; projectId?: string }) => (treeId ? `tree:${treeId}` : `project:${projectId}`)

vi.mock('./Talk/index.js', () => ({
  default: (props: { treeId?: string; projectId?: string; room?: string; onRoom: (room: string) => void; onBoard: (place?: { branchId: string; leafId?: string }) => void }) => (
    <div data-testid="talk">
      Talk for {scoped(props)} in {props.room ?? 'general'}
      <button type="button" onClick={() => props.onRoom('story-l1')}>to-story-room</button>
      <button type="button" onClick={() => props.onBoard({ branchId: 'b1', leafId: 'l1' })}>to-story-on-board</button>
    </div>
  ),
}))
vi.mock('./Board/index.js', () => ({
  default: (props: { treeId?: string; projectId?: string; branchId?: string; leafId?: string; onOpen: (place: { branchId?: string; leafId?: string }) => void; onRoom: (room: string) => void }) => (
    <div data-testid="board">
      Board for {scoped(props)}{props.branchId ? ` in ${props.branchId}` : ''}{props.leafId ? ` at ${props.leafId}` : ''}
      <button type="button" onClick={() => props.onOpen({ branchId: 'b2' })}>to-epic</button>
      <button type="button" onClick={() => props.onRoom('feature-b2')}>to-epic-room</button>
    </div>
  ),
}))
vi.mock('./Strip/ProjectStrip.js', () => ({ default: (props: { treeId?: string; projectId?: string }) => <div data-testid="strip">Strip for {scoped(props)}</div> }))
vi.mock('./Files/index.js', () => ({ default: (props: { treeId?: string; projectId?: string }) => <div data-testid="files">Files for {scoped(props)}</div> }))
vi.mock('./Releases/index.js', () => ({ default: (props: { treeId?: string; projectId?: string }) => <div data-testid="releases">Releases for {scoped(props)}</div> }))
vi.mock('./People/index.js', () => ({ default: (props: { treeId?: string; projectId?: string }) => <div data-testid="people">People for {scoped(props)}</div> }))
vi.mock('./Settings/index.js', () => ({
  default: (props: { treeId?: string; projectId?: string; onDeleted: () => void }) => (
    <div data-testid="settings">Settings for {scoped(props)}<button type="button" onClick={props.onDeleted}>delete-it</button></div>
  ),
}))

const onGo = vi.fn<(next: ProjectAt, how?: { replace: boolean }) => void>()
const onBack = vi.fn()

const renderAt = (at: ProjectAt) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <ProjectPage at={at} onGo={onGo} onBack={onBack} />
  </QueryClientProvider>,
)

beforeEach(() => {
  onGo.mockClear()
  onBack.mockClear()
  saidNow.splice(0)
  connectionFollowers.clear()
  useDeletionsStore.setState({ followed: [], restored: {} })
  useShellStore.getState().setUser({ id: 'ann', email: 'ann@example.com', permissions: { use: true } })
  vi.mocked(groveApi.listTrees).mockResolvedValue([{ id: 't-shop', name: 'Shop plan', projectIds: ['p-shop'] }, { id: 't-paper', name: 'Paper' }] as never)
  vi.mocked(projectsApi.listProjects).mockResolvedValue([{ id: 'p-shop', name: 'Shop', can: ['see', 'invite', 'change'] }, { id: 'p-bare', name: 'Bare', can: ['see'] }] as never)
})

afterEach(() => {
  useShellStore.getState().setUser(null)
})

describe('a project\'s page', () => {
  it('opens on its talk under the project\'s name, with six tabs for its owner and a way back to Projects', async () => {
    renderAt({ id: 'p-shop', tab: 'talk' })
    expect(await screen.findByText('Talk for tree:t-shop in general')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: 'Shop' })).toBeInTheDocument()
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Talk', 'Board', 'Releases', 'Files', 'People', 'Settings'])
    expect(screen.getByRole('tab', { name: 'Talk' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByTestId('strip')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Back to Projects' }))
    expect(onBack).toHaveBeenCalled()
  })

  it('tells Koala its person has the project open, again when the connection comes back, and that they left with the page; and shows who is here', async () => {
    const page = renderAt({ id: 'p-shop', tab: 'talk' })
    fireEvent.click(await screen.findByRole('button', { name: '2 here now: ann@example.com and Koala' }))
    expect(onGo).toHaveBeenLastCalledWith({ id: 'p-shop', tab: 'people' })
    expect(saidNow).toEqual([['project-open', { projectId: 'p-shop' }]])
    connectionFollowers.forEach((follower) => follower.connected())
    expect(saidNow).toHaveLength(2)
    socketHandlers.get('typing')!({ projectId: 'p-other', typing: [{ conversationId: 'c', personId: 'bo', email: 'bo@example.com' }] })
    expect(useTypingStore.getState().typing).toEqual([])
    socketHandlers.get('typing')!({ projectId: 'p-shop', typing: [{ conversationId: 'c', personId: 'bo', email: 'bo@example.com' }] })
    expect(useTypingStore.getState().typing).toHaveLength(1)
    connectionFollowers.forEach((follower) => follower.dropped?.())
    expect(useTypingStore.getState().typing).toEqual([])
    page.unmount()
    expect(saidNow.at(-1)).toEqual(['project-left', {}])
    expect(connectionFollowers.size).toBe(0)
  })

  it('goes to the address of the tab, room or place on the board the person picks', async () => {
    renderAt({ id: 'p-shop', tab: 'talk' })
    fireEvent.click(await screen.findByRole('button', { name: 'to-story-room' }))
    expect(onGo).toHaveBeenLastCalledWith({ id: 'p-shop', tab: 'talk', room: 'story-l1' })
    fireEvent.click(screen.getByRole('button', { name: 'to-story-on-board' }))
    expect(onGo).toHaveBeenLastCalledWith({ id: 'p-shop', tab: 'board', branchId: 'b1', leafId: 'l1' })
    fireEvent.click(screen.getByRole('tab', { name: 'Files' }))
    expect(onGo).toHaveBeenLastCalledWith({ id: 'p-shop', tab: 'files' })
    fireEvent.click(screen.getByRole('button', { name: 'Invite' }))
    expect(onGo).toHaveBeenLastCalledWith({ id: 'p-shop', tab: 'people' })
  })

  it('shows the room, the story on the board with what is going on above it, and each other tab its address names', async () => {
    const room = renderAt({ id: 'p-shop', tab: 'talk', room: 'story-l1' })
    expect(await screen.findByText('Talk for tree:t-shop in story-l1')).toBeInTheDocument()
    room.unmount()
    const board = renderAt({ id: 'p-shop', tab: 'board', branchId: 'b1', leafId: 'l1' })
    expect(await screen.findByText('Board for tree:t-shop in b1 at l1')).toBeInTheDocument()
    expect(screen.getByTestId('strip')).toHaveTextContent('Strip for tree:t-shop')
    fireEvent.click(screen.getByRole('button', { name: 'to-epic' }))
    expect(onGo).toHaveBeenLastCalledWith({ id: 'p-shop', tab: 'board', branchId: 'b2' })
    fireEvent.click(screen.getByRole('button', { name: 'to-epic-room' }))
    expect(onGo).toHaveBeenLastCalledWith({ id: 'p-shop', tab: 'talk', room: 'feature-b2' })
    board.unmount()
    for (const tab of ['releases', 'files', 'people', 'settings'] as const) {
      const shown = renderAt({ id: 'p-shop', tab })
      expect(await screen.findByTestId(tab)).toHaveTextContent('tree:t-shop')
      shown.unmount()
    }
  })

  it('opens a project that has no plan yet by its id, and a plan that has no project by the plan\'s', async () => {
    const bare = renderAt({ id: 'p-bare', tab: 'board' })
    expect(await screen.findByText('Board for project:p-bare')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: 'Bare' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Invite' })).toBeNull()
    bare.unmount()
    renderAt({ id: 't-paper', tab: 'talk' })
    expect(await screen.findByText('Talk for tree:t-paper in general')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: 'Paper' })).toBeInTheDocument()
    expect(onGo).not.toHaveBeenCalled()
  })

  it('moves an address that names a project\'s plan to the project\'s own, keeping the place', async () => {
    renderAt({ id: 't-shop', tab: 'board', branchId: 'b1' })
    expect(await screen.findByText('Board for tree:t-shop in b1')).toBeInTheDocument()
    await vi.waitFor(() => expect(onGo).toHaveBeenLastCalledWith({ id: 'p-shop', tab: 'board', branchId: 'b1' }, { replace: true }))
  })

  it('gives someone the owner invited four tabs, and says a tab that is the owner\'s is not theirs', async () => {
    useShellStore.getState().setUser({ id: 'cy', email: 'cy@example.com', permissions: { use: false } })
    const talk = renderAt({ id: 'p-shop', tab: 'talk' })
    expect(await screen.findByTestId('talk')).toBeInTheDocument()
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Talk', 'Board', 'Files', 'People'])
    expect(screen.queryByRole('status')).toBeNull()
    talk.unmount()
    for (const [tab, said] of [['settings', 'Settings'], ['releases', 'Releases']] as const) {
      const shown = renderAt({ id: 'p-shop', tab })
      expect(await screen.findByTestId('talk')).toBeInTheDocument()
      expect(screen.queryByTestId(tab)).toBeNull()
      expect(screen.getByRole('status')).toHaveTextContent(`${said} are only for this project's owner; here is its talk.`)
      shown.unmount()
    }
  })

  it('gives work without a project its own page, its board and its settings, and says what comes only with a project', async () => {
    const work = renderAt({ id: 't-paper', tab: 'talk' })
    expect(await screen.findByText('Talk for tree:t-paper in general')).toBeInTheDocument()
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Work', 'Board', 'Settings'])
    work.unmount()
    for (const [tab, said] of [['files', 'Files'], ['releases', 'Releases'], ['people', 'People']] as const) {
      const shown = renderAt({ id: 't-paper', tab })
      expect(await screen.findByTestId('talk')).toBeInTheDocument()
      expect(screen.queryByTestId(tab)).toBeNull()
      expect(screen.getByRole('status')).toHaveTextContent(`${said} come with a project, and this has none; here is its work.`)
      shown.unmount()
    }
  })

  it('asks again for a project the lists it holds lack, as one just made, and says there is none only once the server does not have it either', async () => {
    vi.mocked(projectsApi.listProjects).mockResolvedValueOnce([] as never)
    const made = renderAt({ id: 'p-shop', tab: 'talk' })
    expect(await screen.findByText('Talk for tree:t-shop in general')).toBeInTheDocument()
    made.unmount()
    renderAt({ id: 'gone', tab: 'talk' })
    expect(await screen.findByTestId('no-project')).toHaveTextContent('There is no project here')
    expect(screen.queryByRole('tab')).toBeNull()
  })

  it('goes back to Projects once the project is being deleted, and says what did not come back on one just restored', async () => {
    const settings = renderAt({ id: 'p-shop', tab: 'settings' })
    fireEvent.click(await screen.findByRole('button', { name: 'delete-it' }))
    expect(onBack).toHaveBeenCalled()
    settings.unmount()
    useDeletionsStore.setState({ followed: [], restored: { 'p-shop': { name: 'Shop', renamed: false, secrets: ['STRIPE_KEY'] } } })
    renderAt({ id: 'p-shop', tab: 'talk' })
    expect(await screen.findByTestId('talk')).toBeInTheDocument()
    expect(within(screen.getByTestId('project-page')).getByRole('status')).toHaveTextContent('Enter its secrets again: STRIPE_KEY')
  })

  it('says it could not read the projects rather than that there is none, and opens it once Koala answers', async () => {
    vi.mocked(projectsApi.listProjects).mockRejectedValueOnce(new Error('Request failed with status code 502'))
    renderAt({ id: 'p-shop', tab: 'talk' })
    await saysItCouldNotRead('projects', 'Request failed with status code 502', () => screen.findByTestId('talk'))
  })
})
