import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ProjectPeople } from './ProjectPeople'
import { PROJECT_PEOPLE_CHANGED, type PeopleOnProject, type ProjectRole } from '../../api/people'
import { api } from '../../../../api/client'
import { socketHandlers as handlers } from '../../../../test/socket-events'
import { saysItCouldNotRead } from '../../../../test/read-failed'

vi.mock('../../../platform/stores/socket', () => import('../../../../test/socket-events'))
vi.mock('../../../../api/client', async (importOriginal) => (await import('../../../../test/mocked-api')).mockedApi(importOriginal, 'get', 'post', 'put', 'delete'))

const people = (over: Partial<PeopleOnProject> = {}): PeopleOnProject => ({ members: [], invites: [], ...over })
const COLLABORATOR: ProjectRole = { id: 'collaborator', name: 'Collaborator', actions: ['message', 'ask', 'work', 'see-builds'], default: true }
const BUILDER: ProjectRole = { id: 'builder', name: 'Builder', actions: ['message', 'ask', 'work', 'see-builds', 'build'] }
const answering = (answer: PeopleOnProject, roles: ProjectRole[] = [COLLABORATOR, BUILDER]) =>
  vi.mocked(api.get).mockImplementation((url: string) => Promise.resolve({ data: url.endsWith('/roles') ? { roles } : answer }))
const refusing = (status: number, error: string) => Object.assign(new Error(error), { isAxiosError: true, response: { status, data: { error } } })

const renderPeople = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <ProjectPeople projectId="p1" />
  </QueryClientProvider>,
)

describe('People, in a project\'s settings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    handlers.clear()
  })

  it.each([
    ['people on this project', '/people'],
    ['roles', '/roles'],
  ])('says it could not read the %s, with Try again, rather than leaving them out, and shows them once Koala answers', async (what, path) => {
    const read = people({ members: [{ personId: 'bo', email: 'bo@example.com', joinedAt: '2026-12-18T10:00:00.000Z' }] })
    let refused = false
    vi.mocked(api.get).mockImplementation((url: string) => {
      if (url.endsWith(path) && !refused) {
        refused = true
        return Promise.reject(new Error('Request failed with status code 502'))
      }
      return Promise.resolve({ data: url.endsWith('/roles') ? { roles: [COLLABORATOR, BUILDER] } : read })
    })
    renderPeople()
    await saysItCouldNotRead(what, 'Request failed with status code 502', () => screen.findByRole('combobox', { name: 'Role of bo@example.com' }))
  })

  it('lists who is on the project with when they joined, and each invite still waiting with when it expires', async () => {
    answering(people({
      members: [{ personId: 'bo', email: 'bo@example.com', joinedAt: '2026-12-18T10:00:00.000Z' }],
      invites: [{ id: 'i1', email: 'cy@example.com', createdAt: '2026-12-18T11:00:00.000Z', expiresAt: '2026-12-25T11:00:00.000Z' }],
    }))
    renderPeople()
    expect(await screen.findByText('bo@example.com')).toBeDefined()
    expect(screen.getByText('cy@example.com').closest('li')?.textContent).toMatch(/waiting, expires/)
    expect(vi.mocked(api.get)).toHaveBeenCalledWith('/projects/p1/people')
  })

  it('invites an address and shows it waiting; when root could not send the email, says why and gives the link to pass on', async () => {
    answering(people())
    vi.mocked(api.post).mockResolvedValue({ data: { invite: { id: 'i2', email: 'dee@example.com', createdAt: 't', expiresAt: '2026-12-25T11:00:00.000Z' }, link: 'https://koala.example/#/join?code=abc', emailed: false, why: 'root sends no mail' } })
    renderPeople()
    await screen.findByText('No one else is on this project yet.')
    fireEvent.change(screen.getByLabelText('Email address to invite'), { target: { value: 'dee@example.com' } })
    answering(people({ invites: [{ id: 'i2', email: 'dee@example.com', createdAt: 't', expiresAt: '2026-12-25T11:00:00.000Z' }] }))
    fireEvent.click(screen.getByRole('button', { name: 'Invite' }))
    expect(await screen.findByText('The email did not go: root sends no mail. Send them this link yourself:')).toBeDefined()
    expect(screen.getByText('https://koala.example/#/join?code=abc')).toBeDefined()
    expect(vi.mocked(api.post)).toHaveBeenCalledWith('/projects/p1/people', { email: 'dee@example.com' })
    expect(await screen.findByText('dee@example.com')).toBeDefined()
  })

  it('invites with the role the owner picks, and shows the role a waiting invite carries', async () => {
    answering(people({ invites: [{ id: 'i1', email: 'cy@example.com', createdAt: 't', expiresAt: '2026-12-25T11:00:00.000Z', as: 'builder' }] }))
    vi.mocked(api.post).mockResolvedValue({ data: { invite: { id: 'i3', email: 'eve@example.com', createdAt: 't', expiresAt: '2026-12-25T11:00:00.000Z', as: 'builder' }, link: 'l', emailed: true } })
    renderPeople()
    expect((await screen.findByText('cy@example.com')).closest('li')?.textContent).toMatch(/as Builder/)
    const role = await screen.findByLabelText('Role to invite with')
    expect((role as HTMLSelectElement).value).toBe('collaborator')
    fireEvent.change(screen.getByLabelText('Email address to invite'), { target: { value: 'eve@example.com' } })
    fireEvent.change(role, { target: { value: 'builder' } })
    fireEvent.click(screen.getByRole('button', { name: 'Invite' }))
    await waitFor(() => expect(vi.mocked(api.post)).toHaveBeenCalledWith('/projects/p1/people', { email: 'eve@example.com', as: 'builder' }))
  })

  it('says what root refused, and that root cannot be reached, in root\'s own words', async () => {
    answering(people())
    vi.mocked(api.post).mockRejectedValueOnce(refusing(429, 'You have invited as many people as you may for now'))
    renderPeople()
    await screen.findByText('No one else is on this project yet.')
    fireEvent.change(screen.getByLabelText('Email address to invite'), { target: { value: 'eve@example.com' } })
    fireEvent.click(screen.getByRole('button', { name: 'Invite' }))
    expect((await screen.findByRole('alert')).textContent).toBe('You have invited as many people as you may for now')
  })

  it('withdraws a waiting invite and removes someone, then reads who is on it again', async () => {
    answering(people({
      members: [{ personId: 'bo', email: 'bo@example.com', joinedAt: '2026-12-18T10:00:00.000Z' }],
      invites: [{ id: 'i1', email: 'cy@example.com', createdAt: 't', expiresAt: '2026-12-25T11:00:00.000Z' }],
    }))
    vi.mocked(api.delete).mockResolvedValue({ data: {} })
    renderPeople()
    fireEvent.click(await screen.findByRole('button', { name: 'Withdraw the invite to cy@example.com' }))
    await waitFor(() => expect(vi.mocked(api.delete)).toHaveBeenCalledWith('/projects/p1/invites/i1'))
    fireEvent.click(screen.getByRole('button', { name: 'Remove bo@example.com' }))
    await waitFor(() => expect(vi.mocked(api.delete)).toHaveBeenCalledWith('/projects/p1/people/bo'))
    expect(vi.mocked(api.get).mock.calls.length).toBeGreaterThanOrEqual(3)
  })

  it('shows the role each person holds and what they hold beside it, and gives them another, keeping what was theirs alone', async () => {
    answering(people({ members: [{ personId: 'bo', email: 'bo@example.com', joinedAt: '2026-12-18T10:00:00.000Z', plus: ['see-env'], minus: ['ask'] }] }))
    vi.mocked(api.put).mockResolvedValue({ data: { personId: 'bo', email: 'bo@example.com', joinedAt: 't', as: 'builder', plus: ['see-env'], minus: ['ask'] } })
    renderPeople()
    const role = await screen.findByRole('combobox', { name: 'Role of bo@example.com' })
    await waitFor(() => expect((role as HTMLSelectElement).value).toBe('collaborator'))
    expect(screen.getByText('bo@example.com').closest('li')?.textContent).toMatch(/also: See its environment · not: Ask Koala in it/)
    fireEvent.change(role, { target: { value: 'builder' } })
    await waitFor(() => expect(vi.mocked(api.put)).toHaveBeenCalledWith('/projects/p1/people/bo', { as: 'builder', plus: ['see-env'], minus: ['ask'] }))
  })

  it('says why a role was not given, in the server\'s words', async () => {
    answering(people({ members: [{ personId: 'bo', email: 'bo@example.com', joinedAt: '2026-12-18T10:00:00.000Z' }] }))
    vi.mocked(api.put).mockRejectedValueOnce(refusing(503, 'root cannot be reached: ECONNREFUSED'))
    renderPeople()
    fireEvent.change(await screen.findByRole('combobox', { name: 'Role of bo@example.com' }), { target: { value: 'builder' } })
    expect((await screen.findByRole('alert')).textContent).toBe('root cannot be reached: ECONNREFUSED')
  })

  it('reads who is on it again when root says it changed, as when someone joins', async () => {
    answering(people())
    renderPeople()
    await screen.findByText('No one else is on this project yet.')
    answering(people({ members: [{ personId: 'bo', email: 'bo@example.com', joinedAt: '2026-12-18T10:00:00.000Z' }] }))
    handlers.get(PROJECT_PEOPLE_CHANGED)!({})
    expect(await screen.findByText('bo@example.com')).toBeDefined()
  })

  it('says why no one can be put on the project when this Koala has no root to keep them', async () => {
    vi.mocked(api.get).mockRejectedValue(refusing(404, 'Only a Koala signed in through root has people on its projects'))
    renderPeople()
    expect((await screen.findByRole('alert')).textContent).toBe('Only a Koala signed in through root has people on its projects')
  })
})
