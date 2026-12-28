import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { KoalaPeople } from './KoalaPeople'
import { AppPeople } from './AppPeople'
import { Queried } from '../../../test/queried'
import { PROJECT_PEOPLE_CHANGED, type KoalaPeopleList, type ProjectRole } from '../api/people'
import { api } from '../../../api/client'
import { socketHandlers as handlers } from '../../../test/socket-events'
import { refused } from '../../../test/refused'
import { saysItCouldNotRead } from '../../../test/read-failed'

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
const BOOKS = { app: 'dep-books', name: 'Books', normal: 'user', admin: 'admin', choices: ['user', 'admin'] }
const dee: KoalaPeopleList['people'][number] = { personId: 'dee', email: 'dee@example.com', projects: [], apps: [{ app: 'dep-books', name: 'Books', as: 'user', joinedAt: '2026-12-19T10:00:00.000Z' }] }
const waitingOnBooks = { id: 'i3', email: 'eve@example.com', app: 'dep-books', appName: 'Books', as: 'admin', createdAt: '2026-12-19T11:00:00.000Z', expiresAt: '2026-12-26T11:00:00.000Z' }

const answering = (list: Omit<KoalaPeopleList, 'apps'>, apps: KoalaPeopleList['apps'] = []) =>
  vi.mocked(api.get).mockImplementation((url: string) => Promise.resolve({ data: url === '/koala-people' ? { ...list, apps } : url.endsWith('/roles') ? { roles: [COLLABORATOR, BUILDER] } : PROJECTS }))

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

  it('removes nobody when the owner keeps them instead of confirming', async () => {
    answering({ people: [bo], invites: [] })
    renderPeople()
    fireEvent.click(await screen.findByRole('button', { name: 'Remove bo@example.com from everything here' }))
    fireEvent.click(screen.getByRole('button', { name: 'Keep them' }))
    expect(screen.queryByRole('button', { name: /^Yes, remove/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Remove bo@example.com from everything here' })).toBeDefined()
    expect(api.delete).not.toHaveBeenCalled()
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

  it('lists an app shared on its own with the person\'s role on it, changes it, removes them from it, and withdraws an app invite waiting', async () => {
    answering({ people: [dee, bo], invites: [waitingOnBooks] }, [BOOKS])
    vi.mocked(api.put).mockResolvedValue({ data: {} })
    vi.mocked(api.delete).mockResolvedValue({ data: {} })
    renderPeople()
    const row = await screen.findByRole('group', { name: 'dee@example.com' })
    const role = within(row).getByRole('combobox', { name: 'Role of dee@example.com on Books' }) as HTMLSelectElement
    expect([role.value, Array.from(role.options).map((option) => option.textContent)]).toEqual(['user', ['user (normal)', 'admin']])
    expect(within(screen.getByRole('group', { name: 'bo@example.com' })).getByText('Shop Odoo: admin')).toBeDefined()
    expect(screen.getByText('eve@example.com').closest('li')?.textContent).toMatch(/invited to Books as admin, waiting, expires/)
    fireEvent.change(role, { target: { value: 'admin' } })
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/koala-people/apps/dep-books/dee', { as: 'admin' }))
    fireEvent.click(within(row).getByRole('button', { name: 'Remove dee@example.com from Books' }))
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith('/koala-people/apps/dep-books/dee'))
    fireEvent.click(within(row).getByRole('button', { name: 'Remove dee@example.com from everything here' }))
    expect(within(row).getByRole('button', { name: 'Yes, remove dee@example.com from Books' })).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw the invite to eve@example.com' }))
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith('/koala-people/apps/dep-books/invites/i3'))
  })

  it('reads everyone again when root says who is on a project changed', async () => {
    answering({ people: [], invites: [] })
    renderPeople()
    expect(await screen.findByText('Nothing on this Koala is shared with anyone yet.')).toBeDefined()
    answering({ people: [bo], invites: [] })
    await handlers.get(PROJECT_PEOPLE_CHANGED)!({})
    expect(await screen.findByRole('group', { name: 'bo@example.com' })).toBeDefined()
  })

  it('says it could not read the people, in root\'s words, and lists them once Try again reads them', async () => {
    vi.mocked(api.get).mockImplementation((url: string) => (url === '/koala-people' ? Promise.reject(refused(503, { error: 'root cannot be reached: ECONNREFUSED' })) : Promise.resolve({ data: PROJECTS })))
    renderPeople()
    expect(await screen.findByRole('alert')).toBeDefined()
    answering({ people: [bo], invites: [] })
    await saysItCouldNotRead('people', 'root cannot be reached: ECONNREFUSED', () => screen.findByRole('group', { name: 'bo@example.com' }))
  })

  it('says it could not read the projects rather than offering no project to invite to, and offers them once Try again reads them', async () => {
    let projectsFail = true
    vi.mocked(api.get).mockImplementation((url: string) => {
      if (url === '/koala-people') return Promise.resolve({ data: { people: [], invites: [], apps: [] } })
      if (url.endsWith('/roles')) return Promise.resolve({ data: { roles: [COLLABORATOR] } })
      return projectsFail ? Promise.reject(refused(503, { error: 'Mongo is down' })) : Promise.resolve({ data: PROJECTS })
    })
    renderPeople()
    expect(await screen.findByRole('alert')).toBeDefined()
    projectsFail = false
    await saysItCouldNotRead('projects', 'Mongo is down', () => screen.findByRole('combobox', { name: 'Project to invite them to' }))
  })

  it('says it could not read a project\'s roles beside that project, rather than leaving its role out', async () => {
    let rolesFail = true
    vi.mocked(api.get).mockImplementation((url: string) => {
      if (url === '/koala-people') return Promise.resolve({ data: { people: [{ ...bo, projects: [bo.projects[0]!], apps: [] }], invites: [], apps: [] } })
      if (url.endsWith('/roles')) return rolesFail ? Promise.reject(refused(503, { error: 'Mongo is down' })) : Promise.resolve({ data: { roles: [COLLABORATOR, BUILDER] } })
      return Promise.resolve({ data: PROJECTS })
    })
    renderPeople()
    expect(await screen.findByRole('alert')).toBeDefined()
    rolesFail = false
    await saysItCouldNotRead('roles on Shop', 'Mongo is down', () => screen.findByRole('combobox', { name: 'Role of bo@example.com on Shop' }))
  })
})

describe('People, on an app\'s own page', () => {
  const withShop: KoalaPeopleList['people'][number] = { ...bo, projects: [bo.projects[0]!], apps: [{ app: 'dep-books', name: 'Books', projectId: 'p1', as: 'admin' }] }
  const elsewhere: KoalaPeopleList['people'][number] = { personId: 'gil', email: 'gil@example.com', projects: [], apps: [{ app: 'dep-other', name: 'Other', as: 'user', joinedAt: '2026-12-19T10:00:00.000Z' }] }
  const renderAppPeople = () => render(<AppPeople app="dep-books" name="Books" />, { wrapper: Queried })

  beforeEach(() => {
    vi.clearAllMocks()
    handlers.clear()
  })

  it('lists only who reaches this app, each with their role on it, and the invites to it waiting', async () => {
    answering({ people: [dee, withShop, elsewhere], invites: [waitingOnBooks, waiting] }, [BOOKS])
    renderAppPeople()
    const row = await screen.findByRole('group', { name: 'dee@example.com' })
    expect((within(row).getByRole('combobox', { name: 'Role of dee@example.com on Books' }) as HTMLSelectElement).value).toBe('user')
    expect(within(screen.getByRole('group', { name: 'bo@example.com' })).getByText('admin, with Shop')).toBeDefined()
    expect(screen.queryByRole('group', { name: 'gil@example.com' })).toBeNull()
    expect(screen.getByText('eve@example.com').closest('li')?.textContent).toMatch(/invited as admin, waiting, expires/)
    expect(screen.queryByText('cy@example.com')).toBeNull()
  })

  it('shares the app with an address, giving its normal role unless the owner picks another, and says when the email did not go', async () => {
    answering({ people: [], invites: [] }, [BOOKS])
    vi.mocked(api.post).mockResolvedValue({ data: { invite: { id: 'i4', email: 'gus@example.com', createdAt: 't', expiresAt: 't' }, link: 'https://root.example/join/abc', emailed: false, why: 'mail is down' } })
    renderAppPeople()
    expect(await screen.findByText('Books is not shared with anyone yet.')).toBeDefined()
    const role = screen.getByRole('combobox', { name: 'Role to give them on Books' }) as HTMLSelectElement
    expect(role.value).toBe('user')
    fireEvent.change(screen.getByLabelText('Email address to invite'), { target: { value: 'gus@example.com' } })
    fireEvent.click(screen.getByRole('button', { name: 'Invite' }))
    await waitFor(() => expect(api.post).toHaveBeenLastCalledWith('/koala-people/apps/dep-books', { email: 'gus@example.com', as: 'user' }))
    expect(await screen.findByText('https://root.example/join/abc')).toBeDefined()
    fireEvent.change(role, { target: { value: 'admin' } })
    fireEvent.change(screen.getByLabelText('Email address to invite'), { target: { value: 'hal@example.com' } })
    fireEvent.click(screen.getByRole('button', { name: 'Invite' }))
    await waitFor(() => expect(api.post).toHaveBeenLastCalledWith('/koala-people/apps/dep-books', { email: 'hal@example.com', as: 'admin' }))
  })

  it('says it could not read who reaches the app, and lists them once Try again reads them', async () => {
    vi.mocked(api.get).mockRejectedValueOnce(refused(503, { error: 'root cannot be reached: ECONNREFUSED' }))
    renderAppPeople()
    expect(await screen.findByRole('alert')).toBeDefined()
    answering({ people: [dee], invites: [] }, [BOOKS])
    await saysItCouldNotRead('people', 'root cannot be reached: ECONNREFUSED', () => screen.findByRole('group', { name: 'dee@example.com' }))
  })

  it('says an app that does not sign people in through root cannot be shared', async () => {
    answering({ people: [], invites: [] })
    renderAppPeople()
    expect(await screen.findByText('Books does not sign people in through root, so it cannot be shared.')).toBeDefined()
    expect(screen.queryByLabelText('Email address to invite')).toBeNull()
  })

  it('reads its people again when root says who reaches it changed, and says root\'s refusal in its words', async () => {
    answering({ people: [], invites: [] }, [BOOKS])
    renderAppPeople()
    await screen.findByText('Books is not shared with anyone yet.')
    answering({ people: [dee], invites: [] }, [BOOKS])
    await handlers.get(PROJECT_PEOPLE_CHANGED)!({})
    expect(await screen.findByRole('group', { name: 'dee@example.com' })).toBeDefined()
    vi.mocked(api.post).mockRejectedValue(refused(429, { error: 'You have invited too many people this hour; try again in 30 minutes' }))
    fireEvent.change(screen.getByLabelText('Email address to invite'), { target: { value: 'gus@example.com' } })
    fireEvent.click(screen.getByRole('button', { name: 'Invite' }))
    expect((await screen.findByRole('alert')).textContent).toBe('You have invited too many people this hour; try again in 30 minutes')
  })
})
