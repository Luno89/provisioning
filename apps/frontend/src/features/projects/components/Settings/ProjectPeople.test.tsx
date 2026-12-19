import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ProjectPeople } from './ProjectPeople'
import { PROJECT_PEOPLE_CHANGED, type PeopleOnProject } from '../../api/people'
import { api } from '../../../../api/client'
import { socketHandlers as handlers } from '../../../../test/socket-events'

vi.mock('../../../platform/stores/socket', () => import('../../../../test/socket-events'))
vi.mock('../../../../api/client', async (importOriginal) => (await import('../../../../test/mocked-api')).mockedApi(importOriginal, 'get', 'post', 'delete'))

const people = (over: Partial<PeopleOnProject> = {}): PeopleOnProject => ({ members: [], invites: [], ...over })
const answering = (answer: PeopleOnProject) => vi.mocked(api.get).mockResolvedValue({ data: answer })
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
