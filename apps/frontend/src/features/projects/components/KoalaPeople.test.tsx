import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { KoalaPeople } from './KoalaPeople'
import { PROJECT_PEOPLE_CHANGED, type KoalaPeopleList, type ProjectRole } from '../api/people'
import { api } from '../../../api/client'
import { socketHandlers as handlers } from '../../../test/socket-events'
import { refused } from '../../../test/refused'
import { useState, type ReactNode } from 'react'

vi.mock('../../platform/stores/socket', () => import('../../../test/socket-events'))
vi.mock('../../../api/client', async (importOriginal) => (await import('../../../test/mocked-api')).mockedApi(importOriginal, 'get', 'post', 'put', 'delete'))

const COLLABORATOR: ProjectRole = { id: 'collaborator', name: 'Collaborator', actions: ['message', 'ask', 'work', 'see-builds'], default: true }
const BUILDER: ProjectRole = { id: 'builder', name: 'Builder', actions: ['message', 'ask', 'work', 'see-builds', 'build'] }
const PROJECTS = [{ id: 'p1', name: 'Shop' }, { id: 'p2', name: 'Blog' }]

const bo: KoalaPeopleList['people'][number] = {
  personId: 'bo',
  email: 'bo@example.com',
  projects: [
    { projectId: 'p1', name: 'Shop', joinedAt: '2026-12-18T10:00:00.000Z' },
    { projectId: 'p2', name: 'Blog', joinedAt: '2026-12-18T10:00:00.000Z', as: 'builder', minus: ['work'] },
  ],
  apps: [{ app: 'odoo-1', name: 'Shop Odoo', projectId: 'p1', as: 'admin' }],
}
const waiting = { id: 'i1', email: 'cy@example.com', projectId: 'p2', projectName: 'Blog', createdAt: '2026-12-18T11:00:00.000Z', expiresAt: '2026-12-25T11:00:00.000Z' }

const answering = (list: KoalaPeopleList) =>
  vi.mocked(api.get).mockImplementation((url: string) => Promise.resolve({ data: url === '/koala-people' ? list : url.endsWith('/roles') ? { roles: [COLLABORATOR, BUILDER] } : PROJECTS }))
function Queried({ children }: { children: ReactNode }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }))
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>
}

const renderPeople = () => render(<KoalaPeople />, { wrapper: Queried })

describe('People, in the owner\'s Koala settings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    handlers.clear()
  })

  it('lists each person once with each project they are on and their role there, the apps that come with them, and the invites waiting', async () => {
    answering({ people: [bo], invites: [waiting] })
    renderPeople()
    const row = await screen.findByRole('group', { name: 'bo@example.com' })
    expect((await within(row).findByRole('combobox', { name: 'Role of bo@example.com on Shop' }) as HTMLSelectElement).value).toBe('collaborator')
    expect((within(row).getByRole('combobox', { name: 'Role of bo@example.com on Blog' }) as HTMLSelectElement).value).toBe('builder')
    expect(within(row).getByText('not: Work on its board and plans')).toBeDefined()
    expect(within(row).getByText('Shop Odoo: admin')).toBeDefined()
    expect(screen.getByText('cy@example.com').closest('li')?.textContent).toMatch(/invited to Blog, waiting, expires/)
  })

  it('changes a person\'s role on one project, keeping their own additions and removals', async () => {
    answering({ people: [bo], invites: [] })
    vi.mocked(api.put).mockResolvedValue({ data: {} })
    renderPeople()
    fireEvent.change(await screen.findByRole('combobox', { name: 'Role of bo@example.com on Blog' }), { target: { value: 'collaborator' } })
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/projects/p2/people/bo', { as: 'collaborator', minus: ['work'] }))
  })

  it('removes a person from one project, or from everything on this Koala once the owner confirms', async () => {
    answering({ people: [bo], invites: [] })
    vi.mocked(api.delete).mockResolvedValue({ data: {} })
    renderPeople()
    fireEvent.click(await screen.findByRole('button', { name: 'Remove bo@example.com from Shop' }))
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith('/projects/p1/people/bo'))
    fireEvent.click(screen.getByRole('button', { name: 'Remove bo@example.com from everything here' }))
    expect(api.delete).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Yes, remove bo@example.com from Shop and Blog' }))
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith('/koala-people/bo'))
  })

  it('invites an address to the project picked, and withdraws an invite waiting', async () => {
    answering({ people: [], invites: [waiting] })
    vi.mocked(api.post).mockResolvedValue({ data: { invite: { id: 'i2', email: 'dee@example.com', createdAt: 't', expiresAt: 't' }, link: 'l', emailed: true } })
    vi.mocked(api.delete).mockResolvedValue({ data: {} })
    renderPeople()
    fireEvent.change(await screen.findByRole('combobox', { name: 'Project to invite them to' }), { target: { value: 'p2' } })
    fireEvent.change(screen.getByLabelText('Email address to invite'), { target: { value: 'dee@example.com' } })
    fireEvent.click(screen.getByRole('button', { name: 'Invite' }))
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/projects/p2/people', { email: 'dee@example.com' }))
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw the invite to cy@example.com' }))
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith('/projects/p2/invites/i1'))
  })

  it('reads everyone again when root says who is on a project changed', async () => {
    answering({ people: [], invites: [] })
    renderPeople()
    expect(await screen.findByText('Nothing on this Koala is shared with anyone yet.')).toBeDefined()
    answering({ people: [bo], invites: [] })
    await handlers.get(PROJECT_PEOPLE_CHANGED)!({})
    expect(await screen.findByRole('group', { name: 'bo@example.com' })).toBeDefined()
  })

  it('says why the people could not be read or changed, in root\'s words', async () => {
    vi.mocked(api.get).mockImplementation((url: string) => (url === '/koala-people' ? Promise.reject(refused(503, { error: 'root cannot be reached: ECONNREFUSED' })) : Promise.resolve({ data: PROJECTS })))
    renderPeople()
    expect((await screen.findByRole('alert')).textContent).toBe('root cannot be reached: ECONNREFUSED')
  })
})
