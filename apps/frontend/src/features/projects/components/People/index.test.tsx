import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import ProjectPeopleTab from './index'
import { socketHandlers as handlers } from '../../../../test/socket-events'
import { saysItCouldNotRead } from '../../../../test/read-failed'
import * as groveApi from '../../api/grove'
import * as projectsApi from '../../api/projects'
import * as peopleApi from '../../api/people'

vi.mock('../../../platform/stores/socket', () => import('../../../../test/socket-events'))
vi.mock('../../api/grove', async (orig) => ({ ...(await orig<typeof groveApi>()), listTrees: vi.fn(), listBranches: vi.fn(async () => []), listLeaves: vi.fn(async () => []) }))
vi.mock('../../api/projects', async (orig) => ({ ...(await orig<typeof projectsApi>()), listProjects: vi.fn() }))
vi.mock('../../api/people', async (orig) => ({ ...(await orig<typeof peopleApi>()), listProjectPeople: vi.fn(), getProjectRoles: vi.fn(), listProjectMembers: vi.fn() }))

const renderIt = (props: { treeId?: string; projectId?: string }) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <ProjectPeopleTab {...props} />
  </QueryClientProvider>,
)

const on = { owner: { personId: 'ann', email: 'ann@example.com' }, members: [{ personId: 'bo', email: 'bo@example.com', joinedAt: 't', role: 'Reviewer' }, { personId: 'cy', email: 'cy@example.com', joinedAt: 't' }] }

describe('a project\'s People tab', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    handlers.clear()
    vi.mocked(groveApi.listTrees).mockResolvedValue([{ id: 't1', name: 'Shop', projectIds: ['p1'] }, { id: 't2', name: 'Paper' }] as never)
    vi.mocked(peopleApi.listProjectPeople).mockResolvedValue({ members: [], invites: [] })
    vi.mocked(peopleApi.getProjectRoles).mockResolvedValue([{ id: 'collaborator', name: 'Collaborator', actions: ['message'], default: true }])
    vi.mocked(peopleApi.listProjectMembers).mockResolvedValue(on)
  })

  it('gives whoever may invite the people with their invites, and whoever may change the project its roles', async () => {
    vi.mocked(projectsApi.listProjects).mockResolvedValue([{ id: 'p1', name: 'shop', can: ['change', 'invite'] }] as never)
    renderIt({ treeId: 't1' })
    expect(await screen.findByText('No one else is on this project yet.')).toBeInTheDocument()
    expect(screen.getByLabelText('Email address to invite')).toBeInTheDocument()
    expect(screen.getByText('Roles', { selector: 'h2' })).toBeInTheDocument()
    expect(await screen.findByRole('group', { name: 'Collaborator' })).toBeInTheDocument()
    expect(screen.queryByTestId('own-abilities')).toBeNull()
    expect(peopleApi.listProjectMembers).not.toHaveBeenCalled()
  })

  it('shows someone the owner invited who is on the project and each one\'s role, what they themselves can do, and nothing to invite or change with', async () => {
    vi.mocked(projectsApi.listProjects).mockResolvedValue([{ id: 'p1', name: 'shop', can: ['see', 'message', 'see-builds'] }] as never)
    renderIt({ treeId: 't1' })
    const members = within(await screen.findByTestId('project-members'))
    expect((await members.findAllByRole('listitem')).map((row) => row.textContent)).toEqual(['Koalanot working on anything', 'ann@example.comOwnernot seen here yet', 'bo@example.comReviewernot seen here yet', 'cy@example.comA role this project no longer keepsnot seen here yet'])
    expect(within(screen.getByTestId('own-abilities')).getAllByRole('listitem').map((row) => row.textContent)).toEqual(['See it', 'Write in it', 'See its builds and what is live'])
    expect(screen.queryByLabelText('Email address to invite')).toBeNull()
    expect(screen.queryByText('Roles', { selector: 'h2' })).toBeNull()
    expect([vi.mocked(peopleApi.listProjectPeople).mock.calls, vi.mocked(peopleApi.getProjectRoles).mock.calls]).toEqual([[], []])
  })

  it('tells someone whose role leaves builds out that its rooms and Koala say nothing of them, and tells nobody who sees builds', async () => {
    vi.mocked(projectsApi.listProjects).mockResolvedValue([{ id: 'p1', name: 'shop', can: ['see', 'message', 'ask'] }] as never)
    const first = renderIt({ treeId: 't1' })
    expect(await screen.findByTestId('builds-left-out')).toHaveTextContent('Your role leaves this project\'s builds and releases out: its rooms show you no preview or release notices, and Koala tells you nothing of them.')
    first.unmount()

    vi.mocked(projectsApi.listProjects).mockResolvedValue([{ id: 'p1', name: 'shop', can: ['see', 'message', 'see-builds'] }] as never)
    renderIt({ treeId: 't1' })
    await screen.findByTestId('own-abilities')
    expect(screen.queryByTestId('builds-left-out')).toBeNull()
  })

  it('tells someone whose role cannot approve designs that they can comment on them, and lists the ability for whoever can', async () => {
    vi.mocked(projectsApi.listProjects).mockResolvedValue([{ id: 'p1', name: 'shop', can: ['see', 'message'] }] as never)
    const first = renderIt({ treeId: 't1' })
    expect(await screen.findByText('Your role on this project can comment on designs, not approve them.')).toBeInTheDocument()
    first.unmount()

    vi.mocked(projectsApi.listProjects).mockResolvedValue([{ id: 'p1', name: 'shop', can: ['see', 'message', 'approve-designs'] }] as never)
    renderIt({ treeId: 't1' })
    expect(within(await screen.findByTestId('own-abilities')).getByText('Approve designs')).toBeInTheDocument()
    expect(screen.queryByText(/can comment on designs/)).toBeNull()
  })

  it('reads who is on it again when root says it changed, and says so when it could not be read', async () => {
    vi.mocked(projectsApi.listProjects).mockResolvedValue([{ id: 'p1', name: 'shop', can: ['see'] }] as never)
    vi.mocked(peopleApi.listProjectMembers).mockRejectedValueOnce(new Error('Request failed with status code 502'))
    renderIt({ treeId: 't1' })
    await saysItCouldNotRead('people on this project', 'Request failed with status code 502', () => screen.findByText('bo@example.com'))
    vi.mocked(peopleApi.listProjectMembers).mockResolvedValue({ ...on, members: [] })
    handlers.get('project-people:changed')!({})
    expect(await screen.findByText('ann@example.com')).toBeInTheDocument()
    await vi.waitFor(() => expect(screen.queryByText('bo@example.com')).toBeNull())
  })

  it('says a plan that makes no app has no project to invite people to', async () => {
    vi.mocked(projectsApi.listProjects).mockResolvedValue([] as never)
    renderIt({ treeId: 't2' })
    expect(await screen.findByTestId('no-people')).toHaveTextContent('This plan makes no app, so it has no project to invite people to.')
  })
})
