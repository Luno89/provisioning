import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ProjectMembers } from './ProjectMembers'
import { ProjectFaces } from './ProjectFaces'
import { socketHandlers as handlers } from '../../../../test/socket-events'
import { saysItCouldNotRead } from '../../../../test/read-failed'
import * as engineApi from '../../../engine/api/engine'
import * as groveApi from '../../api/grove'
import * as projectsApi from '../../api/projects'
import * as peopleApi from '../../api/people'
import { useShellStore } from '../../../platform'

vi.mock('../../../platform/stores/socket', () => import('../../../../test/socket-events'))
vi.mock('../../../engine/api/engine', async (orig) => ({ ...(await orig<typeof engineApi>()), listTasks: vi.fn() }))
vi.mock('../../api/grove', async (orig) => ({ ...(await orig<typeof groveApi>()), listTrees: vi.fn(), listBranches: vi.fn(), listLeaves: vi.fn() }))
vi.mock('../../api/projects', async (orig) => ({ ...(await orig<typeof projectsApi>()), listProjects: vi.fn() }))
vi.mock('../../api/people', async (orig) => ({ ...(await orig<typeof peopleApi>()), listProjectMembers: vi.fn() }))

const show = (what: 'members' | 'faces', onOpen = vi.fn()) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {what === 'members' ? <ProjectMembers projectId="p1" /> : <ProjectFaces projectId="p1" onOpen={onOpen} />}
  </QueryClientProvider>,
)

const ann = { personId: 'ann', email: 'ann@example.com', here: true as const }
const bo = { personId: 'bo', email: 'bo@example.com', joinedAt: 't', role: 'Reviewer' }

beforeEach(() => {
  vi.clearAllMocks()
  handlers.clear()
  useShellStore.getState().setUser({ id: 'ann', email: 'ann@example.com', permissions: { use: true } })
  vi.mocked(groveApi.listTrees).mockResolvedValue([{ id: 't1', name: 'Shop', projectIds: ['p1'] }, { id: 't2', name: 'Paper' }] as never)
  vi.mocked(groveApi.listBranches).mockResolvedValue([{ id: 'b1', treeId: 't1', title: 'Slips' }, { id: 'b2', treeId: 't2', title: 'Method' }] as never)
  vi.mocked(groveApi.listLeaves).mockResolvedValue([
    { id: 'l2', branchId: 'b2', title: 'Another plan\'s story', status: 'running', updatedAt: 't' },
    { id: 'l1', branchId: 'b1', title: 'Delivery slip layout', status: 'running', updatedAt: 't' },
  ] as never)
  vi.mocked(projectsApi.listProjects).mockResolvedValue([{ id: 'p1', name: 'Shop', can: ['see'] }] as never)
  vi.mocked(engineApi.listTasks).mockResolvedValue([{ id: 'a', leafId: 'l1', status: 'done' }, { id: 'b', leafId: 'l1', status: 'running' }] as never)
  vi.mocked(peopleApi.listProjectMembers).mockResolvedValue({ owner: ann, members: [bo] })
})

const rows = (name: string) => within(screen.getByRole('list', { name })).getAllByRole('listitem').map((row) => row.textContent)

describe('the people on a project, by who is here', () => {
  it('lists who has it open with Koala and what it works on there, and who does not, moving them as they come and go', async () => {
    show('members')
    expect(await screen.findByText('working “Delivery slip layout”, task 2 of 2')).toBeInTheDocument()
    expect(rows('Here now')).toEqual(['ann@example.comOwner', 'Koalaworking “Delivery slip layout”, task 2 of 2'])
    expect(rows('Not here')).toEqual(['bo@example.comReviewernot seen here yet'])
    vi.mocked(peopleApi.listProjectMembers).mockResolvedValue({ owner: ann, members: [{ ...bo, here: true }] })
    handlers.get('here-changed')!({ projectId: 'p2' })
    expect(peopleApi.listProjectMembers).toHaveBeenCalledTimes(1)
    handlers.get('here-changed')!({ projectId: 'p1' })
    await vi.waitFor(() => expect(rows('Here now')).toHaveLength(3))
    expect(screen.queryByRole('list', { name: 'Not here' })).toBeNull()
  })

  it('names Koala\'s story without its tasks to someone who does not see the owner\'s tasks', async () => {
    useShellStore.getState().setUser({ id: 'bo', email: 'bo@example.com', permissions: { use: false } })
    show('members')
    expect(await screen.findByText('working “Delivery slip layout”')).toBeInTheDocument()
    expect(engineApi.listTasks).not.toHaveBeenCalled()
  })

  it('says when what Koala is at could not be read, rather than that it is at nothing', async () => {
    vi.mocked(groveApi.listLeaves).mockRejectedValue(new Error('Request failed with status code 502'))
    show('members')
    await screen.findByText('ann@example.com')
    expect(await screen.findByRole('alert')).toHaveTextContent('Request failed with status code 502')
    expect(screen.queryByText('not working on anything')).toBeNull()
  })
})

describe('the faces in a project\'s header', () => {
  it('are whoever has it open and Koala, named to a screen reader, and open its people', async () => {
    const onOpen = vi.fn()
    show('faces', onOpen)
    const faces = await screen.findByRole('button', { name: '2 here now: ann@example.com and Koala' })
    faces.click()
    expect(onOpen).toHaveBeenCalledTimes(1)
  })

  it('say when who is here could not be read', async () => {
    vi.mocked(peopleApi.listProjectMembers).mockRejectedValueOnce(new Error('Request failed with status code 502'))
    show('faces')
    await saysItCouldNotRead('people on this project', 'Request failed with status code 502', () => screen.findByRole('button', { name: /here now/ }))
  })
})
