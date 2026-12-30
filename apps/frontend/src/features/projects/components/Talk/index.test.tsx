import { render, screen, fireEvent, within, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ProjectTalk } from './index'
import { useShellStore } from '../../../platform'
import * as groveApi from '../../api/grove'
import * as projectsApi from '../../api/projects'
import * as roomsApi from '../../api/project-channel'
import * as talkApi from '../../api/talk'
import * as designsApi from '../../api/designs'
import * as chatPackApi from '../../../engine/api/chat-pack'
import { useSoughtStore } from '../../../engine/stores/sought'
import { saysItCouldNotRead } from '../../../../test/read-failed'

vi.mock('../../api/grove', async (orig) => ({ ...(await orig<typeof groveApi>()), listTrees: vi.fn(), listBranches: vi.fn(), listLeaves: vi.fn(), makeTreeProject: vi.fn(), getTreeRun: vi.fn(async () => ({ state: 'none' as const })) }))
vi.mock('../../api/projects', async (orig) => ({ ...(await orig<typeof projectsApi>()), listProjects: vi.fn() }))
vi.mock('../../api/project-channel', async (orig) => ({ ...(await orig<typeof roomsApi>()), getProjectRooms: vi.fn(), startProjectChat: vi.fn() }))
vi.mock('../../api/talk', async (orig) => ({ ...(await orig<typeof talkApi>()), getTalk: vi.fn(async () => ({ projects: [] })), getKept: vi.fn(async () => []), searchTalk: vi.fn() }))
vi.mock('../../api/designs', async (orig) => ({ ...(await orig<typeof designsApi>()), getDesigns: vi.fn(async () => []) }))
vi.mock('../../../engine/api/chat-pack',async (orig) => ({ ...(await orig<typeof chatPackApi>()), createChatConversation: vi.fn(), listChatConversations: vi.fn(async () => []) }))
vi.mock('../Workspace/ProjectChannel', () => ({ ProjectChannel: ({ projectId }: { projectId: string }) => <div data-testid="channel">{projectId}</div> }))
vi.mock('../Strip/ProjectStrip', () => ({ default: () => null }))
vi.mock('../Workspace/useTreeCards', () => ({ useTreeCards: () => ({ plans: [], count: 0, unreads: [] }) }))
vi.mock('../LeafDetail', () => ({ default: () => null }))
vi.mock('../People/ProjectMembers', () => ({ ProjectMembers: ({ projectId }: { projectId: string }) => <div data-testid="members">{projectId}</div> }))
vi.mock('../Board/ItemChat', () => ({ ItemChat: ({ kind, id, onOpenStory }: { kind: string; id: string; onOpenStory: (story: { leafId: string }) => void }) => <><div data-testid="item-chat">{`${kind} ${id}`}</div><button type="button" onClick={() => onOpenStory({ leafId: 'l1' })}>the story l1</button></> }))
vi.mock('../../../engine/components/ChatSurface', () => ({ default: ({ conversationId, binding }: { conversationId: string; binding?: { treeId?: string; projectId?: string } }) => <div data-testid="chat">{`${conversationId} tree=${binding?.treeId} project=${binding?.projectId}`}</div> }))

const shop = { id: 'p1', name: 'Shop', can: ['see', 'message', 'ask'] }
const onRoom = vi.fn()
const onBoard = vi.fn()

const renderTalk = (props: Partial<Parameters<typeof ProjectTalk>[0]> = {}) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <ProjectTalk treeId="t1" onRoom={onRoom} onBoard={onBoard} {...props} />
  </QueryClientProvider>,
)

const rooms = () => within(screen.getByRole('navigation', { name: 'Rooms' }))

beforeEach(() => {
  onRoom.mockClear()
  onBoard.mockClear()
  vi.mocked(roomsApi.startProjectChat).mockReset()
  vi.mocked(chatPackApi.createChatConversation).mockReset()
  useShellStore.getState().setUser({ id: 'ann', email: 'ann@example.com', permissions: { use: true } })
  vi.mocked(groveApi.listTrees).mockResolvedValue([{ id: 't1', name: 'Shop', projectIds: ['p1'] }, { id: 't2', name: 'Paper' }] as never)
  vi.mocked(groveApi.listBranches).mockResolvedValue([
    { id: 'b2', title: 'Checkout', treeId: 't1', priority: 2 },
    { id: 'b1', title: 'Invoices', treeId: 't1', priority: 1 },
    { id: 'b9', title: 'Method', treeId: 't2' },
  ] as never)
  vi.mocked(groveApi.listLeaves).mockResolvedValue([
    { id: 'l1', branchId: 'b1', title: 'Footer on invoices', status: 'running', updatedAt: 't' },
    { id: 'l2', branchId: 'b2', title: 'Pay by card', status: 'succeeded', verified: true, updatedAt: 't' },
    { id: 'l9', branchId: 'b9', title: 'Sampling', status: 'pending', updatedAt: 't' },
  ] as never)
  vi.mocked(projectsApi.listProjects).mockResolvedValue([shop] as never)
  vi.mocked(roomsApi.getProjectRooms).mockResolvedValue({ general: { id: 'channel-p1', title: 'Shop' }, chats: [{ id: 'c1', title: 'Pricing ideas', messageCount: 2 }] })
})

describe('a project\'s talk', () => {
  it('lists the room for everyone, a room for each story under its epic in the order the work is taken, and the other chats, and opens the room for everyone first', async () => {
    renderTalk()
    expect(await screen.findByTestId('channel')).toHaveTextContent('p1')
    await rooms().findByRole('button', { name: 'Pricing ideas' })
    expect(rooms().getAllByRole('button').map((button) => button.textContent)).toEqual(['# general', 'Invoices', 'Footer on invoices', 'Checkout', 'Pay by card', 'Pricing ideas', '+ New chat'])
    expect(rooms().getByRole('button', { name: '# general' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByTestId('members')).toHaveTextContent('p1')
    expect(screen.getByTestId('talk-work')).toHaveTextContent('2 stories · 1 verified · 1 running')
  })

  it('goes to the room the person picks, and to the board from the work summary', async () => {
    renderTalk()
    await screen.findByTestId('channel')
    fireEvent.click(await rooms().findByRole('button', { name: 'Footer on invoices' }))
    expect(onRoom).toHaveBeenLastCalledWith('story-l1')
    fireEvent.click(rooms().getByRole('button', { name: 'Invoices' }))
    expect(onRoom).toHaveBeenLastCalledWith('feature-b1')
    fireEvent.click(rooms().getByRole('button', { name: 'Pricing ideas' }))
    expect(onRoom).toHaveBeenLastCalledWith('c1')
    fireEvent.click(rooms().getByRole('button', { name: '# general' }))
    expect(onRoom).toHaveBeenLastCalledWith('general')
    fireEvent.click(screen.getByRole('button', { name: 'Open the board' }))
    expect(onBoard).toHaveBeenLastCalledWith()
  })

  it('leads from an epic\'s room to the epic on the board, and from a story named in a room to that story\'s room', async () => {
    renderTalk({ room: 'feature-b2' })
    fireEvent.click(await screen.findByRole('button', { name: 'Open on the board' }))
    expect(onBoard).toHaveBeenLastCalledWith({ branchId: 'b2' })
    fireEvent.click(screen.getByRole('button', { name: 'the story l1' }))
    expect(onRoom).toHaveBeenLastCalledWith('story-l1')
  })

  it('opens a story\'s room with its epic and state above its chat, and leads to the story on the board', async () => {
    renderTalk({ room: 'story-l1' })
    expect(await screen.findByTestId('item-chat')).toHaveTextContent('story l1')
    const head = within(screen.getByTestId('room-head'))
    expect(head.getByRole('heading', { name: 'Footer on invoices' })).toBeInTheDocument()
    expect(head.getByText('Invoices')).toBeInTheDocument()
    expect(head.getByTestId('room-state')).toHaveTextContent('Running')
    fireEvent.click(head.getByRole('button', { name: 'Open on the board' }))
    expect(onBoard).toHaveBeenLastCalledWith({ branchId: 'b1', leafId: 'l1' })
    expect(screen.queryByTestId('channel')).toBeNull()
  })

  it('says at the head of a room whether its design waits or who approved it, in its story\'s room too', async () => {
    const design = { id: 'd1', title: 'Portal', conversationId: 'c1', room: 'c1', roomTitle: 'Pricing ideas', story: { id: 'l1', title: 'Footer on invoices', status: 'running' }, createdAt: 't', updatedAt: 't', options: [] }
    vi.mocked(designsApi.getDesigns).mockResolvedValue([{ ...design, stands: 'approved', approval: { optionId: 'o1', version: 1, by: 'bo@example.com', at: 't', canTakeBack: false } }])
    const story = renderTalk({ room: 'story-l1' })
    expect(await screen.findByTestId('room-design')).toHaveTextContent('Design approved by bo@example.com')
    story.unmount()
    vi.mocked(designsApi.getDesigns).mockResolvedValue([{ ...design, stands: 'waiting' }])
    const chat = renderTalk({ room: 'c1' })
    expect(await screen.findByTestId('room-design')).toHaveTextContent('Design waits for a yes')
    chat.unmount()
    renderTalk({ room: 'story-l2' })
    await screen.findByTestId('item-chat')
    expect(screen.queryByTestId('room-design')).toBeNull()
  })

  it('opens an epic\'s room and another chat, and says so when the room in the address is not there', async () => {
    const epic = renderTalk({ room: 'feature-b2' })
    expect(await screen.findByTestId('item-chat')).toHaveTextContent('feature b2')
    epic.unmount()
    const chat = renderTalk({ room: 'c1' })
    expect(await screen.findByTestId('chat')).toHaveTextContent('c1 tree=t1 project=undefined')
    chat.unmount()
    const gone = renderTalk({ room: 'story-l9' })
    expect(await screen.findByText('This story is no longer on the board.')).toBeInTheDocument()
    gone.unmount()
    renderTalk({ room: 'nope' })
    expect(await screen.findByText(/This chat is not one of the rooms here/)).toBeInTheDocument()
  })

  it('starts another chat in the project for someone the owner invited whose role may ask Koala, and opens it', async () => {
    useShellStore.getState().setUser({ id: 'bo', email: 'bo@example.com', permissions: {} })
    vi.mocked(roomsApi.startProjectChat).mockResolvedValue({ id: 'c2', title: 'New chat' })
    renderTalk()
    await screen.findByTestId('channel')
    fireEvent.click(await rooms().findByRole('button', { name: '+ New chat' }))
    await waitFor(() => expect(onRoom).toHaveBeenLastCalledWith('c2'))
    expect(roomsApi.startProjectChat).toHaveBeenCalledWith('p1')
    expect(chatPackApi.createChatConversation).not.toHaveBeenCalled()
  })

  it('says why a chat could not be started', async () => {
    vi.mocked(roomsApi.startProjectChat).mockRejectedValue(new Error('Your role on this project does not let you ask Koala in it.'))
    renderTalk()
    await screen.findByTestId('channel')
    fireEvent.click(await rooms().findByRole('button', { name: '+ New chat' }))
    expect(await rooms().findByRole('alert')).toHaveTextContent('Your role on this project does not let you ask Koala in it.')
    expect(onRoom).not.toHaveBeenCalled()
  })

  it('gives someone whose role may not ask Koala the same rooms, with no way to start a chat, and their chats bound to the project', async () => {
    useShellStore.getState().setUser({ id: 'bo', email: 'bo@example.com', permissions: {} })
    vi.mocked(projectsApi.listProjects).mockResolvedValue([{ ...shop, can: ['see', 'message'] }] as never)
    renderTalk({ room: 'c1' })
    expect(await screen.findByTestId('chat')).toHaveTextContent('c1 tree=undefined project=p1')
    expect(rooms().getByRole('button', { name: '# general' })).toBeInTheDocument()
    expect(rooms().getByRole('button', { name: 'Footer on invoices' })).toBeInTheDocument()
    expect(rooms().queryByRole('button', { name: '+ New chat' })).toBeNull()
  })

  it('opens work without a project on the work itself instead of a room for everyone, and still lists its stories and the owner\'s chats about it', async () => {
    vi.mocked(chatPackApi.listChatConversations).mockResolvedValue([{ id: 'c7', title: 'On the method', treeId: 't2', messages: [] }, { id: 'c8', title: 'Elsewhere', treeId: 't1', messages: [] }] as never)
    renderTalk({ treeId: 't2' })
    expect(await screen.findByTestId('alone-question')).toHaveTextContent('Paper')
    expect(await screen.findByTestId('alone-state')).toHaveTextContent('Not being worked')
    await rooms().findByRole('button', { name: 'On the method' })
    expect(rooms().getAllByRole('button').map((button) => button.textContent)).toEqual(['The work', 'Method', 'Sampling', 'On the method', '+ New chat'])
    expect(rooms().getByRole('button', { name: 'The work' })).toHaveAttribute('aria-current', 'page')
    fireEvent.click(rooms().getByRole('button', { name: 'The work' }))
    expect(onRoom).toHaveBeenLastCalledWith('general')
    expect(roomsApi.getProjectRooms).not.toHaveBeenCalledWith('t2')
    expect(screen.queryByTestId('members')).toBeNull()
  })

  it('makes a plan that has no project into one when its owner asks, and reads the plans again so the page moves to the project', async () => {
    vi.mocked(groveApi.makeTreeProject).mockResolvedValue({ id: 't2', projectIds: ['project-t2'] } as never)
    renderTalk({ treeId: 't2' })
    const before = vi.mocked(groveApi.listTrees).mock.calls.length
    fireEvent.click(await screen.findByRole('button', { name: 'Make this a project' }))
    await waitFor(() => expect(groveApi.makeTreeProject).toHaveBeenCalledWith('t2'))
    await waitFor(() => expect(vi.mocked(groveApi.listTrees).mock.calls.length).toBeGreaterThan(before))
  })

  it('says why a plan could not be made a project', async () => {
    vi.mocked(groveApi.makeTreeProject).mockRejectedValue(new Error('Paper could not be made a project: You already have 50 projects (limit 50).'))
    renderTalk({ treeId: 't2' })
    fireEvent.click(await screen.findByRole('button', { name: 'Make this a project' }))
    expect(await within(screen.getByTestId('alone-work')).findByRole('alert')).toHaveTextContent('Paper could not be made a project: You already have 50 projects (limit 50).')
  })

  it('counts beside each room what its person has not read, saying when one names them', async () => {
    const counts = (room: string, unread: number, named = 0) => ({ conversationId: room, room, title: room, unread, named })
    vi.mocked(talkApi.getTalk).mockResolvedValue({ projects: [
      { id: 'p1', name: 'Shop', unread: 6, named: 1, rooms: [counts('general', 3, 1), counts('story-l1', 1), counts('feature-b2', 2), counts('c1', 0)] },
      { id: 'p2', name: 'Other', unread: 9, named: 0, rooms: [counts('general', 9)] },
    ] })
    renderTalk()
    await screen.findByTestId('channel')
    expect(await rooms().findByRole('button', { name: '# general 3 unread, 1 names you' })).toBeInTheDocument()
    expect(rooms().getByRole('button', { name: 'Footer on invoices 1 unread' })).toBeInTheDocument()
    expect(rooms().getByRole('button', { name: 'Checkout 2 unread' })).toBeInTheDocument()
    expect(await rooms().findByRole('button', { name: 'Pricing ideas' })).toBeInTheDocument()
  })

  describe('what Koala kept from it', () => {
    const kept = (id: string, over: object = {}) => ({ id, text: `Kept ${id}.`, by: ['Koala'], at: '2026-12-28T10:00:00.000Z', room: 'general', title: '# general', ...over })
    const panel = async () => within((await screen.findByRole('heading', { name: 'Kept from the talk' })).closest('section')!)

    it('shows each memory with whose words it came from, when and the room, which opens it', async () => {
      vi.mocked(talkApi.getKept).mockResolvedValue([
        kept('m1', { text: 'Slips show the phone under the address.', by: ['You', 'bo@example.com'] }),
        kept('m2', { text: 'The VAT number goes on every page.', by: ['cy@example.com'], room: 'story-l1', title: 'Footer on invoices' }),
        kept('m3', { text: 'Friday is release day.', room: undefined, title: 'a room since deleted' }),
      ])
      renderTalk()
      const shown = await panel()
      const [first, second, third] = await shown.findAllByRole('listitem')
      expect(talkApi.getKept).toHaveBeenCalledWith('p1')
      expect(first).toHaveTextContent(/Slips show the phone under the address\.You and bo@example\.com · Dec 28, 2026.* · # general/)
      expect(third).toHaveTextContent('a room since deleted')
      expect(within(third!).queryByRole('button')).toBeNull()
      fireEvent.click(within(second!).getByRole('button', { name: 'Footer on invoices' }))
      expect(onRoom).toHaveBeenLastCalledWith('story-l1')
      expect(shown.getByText('What Koala remembers from this project’s rooms. It stays in this project.')).toBeInTheDocument()
    })

    it('shows the newest five until asked for all of them, and says when nothing is kept yet', async () => {
      vi.mocked(talkApi.getKept).mockResolvedValue(Array.from({ length: 7 }, (_, index) => kept(`m${index}`)))
      const many = renderTalk()
      expect(await (await panel()).findAllByRole('listitem')).toHaveLength(5)
      fireEvent.click((await panel()).getByRole('button', { name: 'Show all 7' }))
      expect((await panel()).getAllByRole('listitem')).toHaveLength(7)
      many.unmount()
      vi.mocked(talkApi.getKept).mockResolvedValue([])
      renderTalk()
      expect(await (await panel()).findByText('Nothing yet. When a talk here settles something that will matter later, Koala keeps it.')).toBeInTheDocument()
    })

    it('says it could not read them rather than that nothing is kept', async () => {
      vi.mocked(talkApi.getKept).mockRejectedValueOnce(new Error('Request failed with status code 502')).mockResolvedValue([])
      renderTalk()
      expect(await (await panel()).findByText(/Koala could not read its memories of this project: Request failed with status code 502/)).toBeInTheDocument()
    })
  })

  describe('searching it', () => {
    const open = async (props: Parameters<typeof renderTalk>[0] = {}) => {
      renderTalk(props)
      fireEvent.click(await screen.findByRole('button', { name: 'Search this project’s talk' }))
      return within(screen.getByRole('search'))
    }
    const lookFor = (words: string) => {
      const search = within(screen.getByRole('search'))
      fireEvent.change(search.getByRole('searchbox', { name: 'What to look for' }), { target: { value: words } })
      fireEvent.click(search.getByRole('button', { name: 'Search' }))
    }

    beforeEach(() => { useSoughtStore.setState({ sought: null }) })

    it('answers each message with its room, who said it and when, and opens the room at that message', async () => {
      vi.mocked(talkApi.searchTalk).mockResolvedValue({ more: 3, found: [{ conversationId: 'conv-l1', messageId: 'm7', room: 'story-l1', title: 'Footer on invoices', by: 'bo@example.com', said: 'the VAT number', at: '2026-12-28T10:00:00.000Z' }] })
      const search = await open()
      lookFor('  vat number ')
      const found = await search.findByRole('button', { name: /Footer on invoices/ })
      expect(talkApi.searchTalk).toHaveBeenCalledWith('p1', 'vat number')
      expect(found).toHaveTextContent(/bo@example\.com.*Dec 28, 2026.*the VAT number/)
      expect(search.getByText('3 older messages have these words too. Add a word to narrow it.')).toBeInTheDocument()
      fireEvent.click(found)
      expect(onRoom).toHaveBeenLastCalledWith('story-l1')
      expect(useSoughtStore.getState().sought).toMatchObject({ conversationId: 'conv-l1', messageId: 'm7' })
      expect(screen.queryByRole('search')).toBeNull()
    })

    it('says when nothing has the words, says why when it could not search, and keeps the room behind it as it was', async () => {
      vi.mocked(talkApi.searchTalk).mockResolvedValueOnce({ found: [], more: 0 }).mockRejectedValueOnce(new Error('Request failed with status code 502'))
      const search = await open({ room: 'story-l1' })
      expect(screen.getByTestId('item-chat')).toBeInTheDocument()
      lookFor('nothing')
      expect(await search.findByText('No message you can see here has “nothing”.')).toBeInTheDocument()
      lookFor('again')
      expect(await search.findByText(/Koala could not read its messages: Request failed with status code 502/)).toBeInTheDocument()
      fireEvent.click(search.getByRole('button', { name: 'Close the search' }))
      expect(screen.queryByRole('search')).toBeNull()
      expect(screen.getByTestId('item-chat')).toBeInTheDocument()
    })

    it('is closed with Escape', async () => {
      const search = await open()
      fireEvent.keyDown(search.getByRole('searchbox', { name: 'What to look for' }), { key: 'a' })
      expect(screen.getByRole('search')).toBeInTheDocument()
      fireEvent.keyDown(search.getByRole('searchbox', { name: 'What to look for' }), { key: 'Escape' })
      expect(screen.queryByRole('search')).toBeNull()
    })

    it('is there in every room of a project, and not on a plan that is its owner\'s alone', async () => {
      for (const room of ['general', 'story-l1', 'feature-b2', 'c1']) {
        const one = renderTalk({ room })
        expect(await screen.findByRole('button', { name: 'Search this project’s talk' })).toBeInTheDocument()
        one.unmount()
      }
      renderTalk({ treeId: 't2' })
      await screen.findByTestId('alone-work')
      expect(screen.queryByRole('button', { name: 'Search this project’s talk' })).toBeNull()
      expect(screen.queryByRole('heading', { name: 'Kept from the talk' })).toBeNull()
    })
  })

  it('says it could not read what is unread rather than showing every room as read', async () => {
    vi.mocked(talkApi.getTalk).mockRejectedValueOnce(new Error('Request failed with status code 502')).mockResolvedValue({ projects: [] })
    renderTalk()
    expect(await screen.findByText(/Koala could not read its unread messages: Request failed with status code 502/)).toBeInTheDocument()
  })

  it('says it could not read the rooms, with Try again, and lists the other chats once Koala answers', async () => {
    vi.mocked(roomsApi.getProjectRooms).mockRejectedValueOnce(new Error('Request failed with status code 502'))
    renderTalk()
    await saysItCouldNotRead('rooms', 'Request failed with status code 502', () => rooms().findByRole('button', { name: 'Pricing ideas' }))
  })
})
