import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ProjectsYoureOn } from './ProjectsYoureOn'
import * as accountsApi from '../api'
import { INSTANCE_GO_URL } from '../../instances'
import { PROJECT_PEOPLE_CHANGED } from '../../projects'
import { socketHandlers as handlers } from '../../../test/socket-events'
import { saysItCouldNotRead } from '../../../test/read-failed'

vi.mock('../../platform/stores/socket', () => import('../../../test/socket-events'))

vi.mock('../api', async (orig) => ({
  ...(await orig<typeof accountsApi>()),
  listProjectsOn: vi.fn(),
}))

const renderList = (refused = false) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <ProjectsYoureOn refused={refused} />
  </QueryClientProvider>,
)

describe('Projects you\'re on, at root', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('lists each project with whose Koala it is on, opening it there through root', async () => {
    vi.mocked(accountsApi.listProjectsOn).mockResolvedValue({ projects: [{ instanceId: 'inst-ann', projectId: 'p1', name: 'Shop', ownerEmail: 'ann@example.com', open: true }] })
    renderList()
    const open = await screen.findByRole('link', { name: 'Open Shop' })
    expect(open.getAttribute('href')).toBe(`${INSTANCE_GO_URL}?project=p1`)
    expect(screen.getByText('ann@example.com\'s Koala')).toBeDefined()
  })

  it('says the owner\'s Koala is offline since when, with no Open, while root cannot reach it', async () => {
    vi.mocked(accountsApi.listProjectsOn).mockResolvedValue({ projects: [{ instanceId: 'inst-ann', projectId: 'p1', name: 'Shop', ownerEmail: 'ann@example.com', open: false, offlineSince: '2026-12-18T09:00:00.000Z' }] })
    renderList()
    expect((await screen.findByTestId('project-offline')).textContent).toMatch(/^The owner's Koala is offline since .+; your project is there, and opens when it is back\.$/)
    expect(screen.queryByRole('link', { name: 'Open Shop' })).toBeNull()
  })

  it('shows nothing when the person is on no one\'s project', async () => {
    vi.mocked(accountsApi.listProjectsOn).mockResolvedValue({ projects: [] })
    const { container } = renderList()
    await vi.waitFor(() => expect(accountsApi.listProjectsOn).toHaveBeenCalled())
    expect(container.textContent).toBe('')
  })

  it('says a Koala did not let them in, when one sent them here, above the projects they are on or alone', async () => {
    vi.mocked(accountsApi.listProjectsOn).mockResolvedValue({ projects: [] })
    const { container } = renderList(true)
    await vi.waitFor(() => expect(accountsApi.listProjectsOn).toHaveBeenCalled())
    expect(screen.getByRole('status').textContent).toBe('That Koala did not let you in: you are not on any of its projects.')
    expect(container.textContent).toBe('That Koala did not let you in: you are not on any of its projects.')
  })

  it('reads the list again when root says who is on a project changed, so a project shared with them appears and one they were taken off goes', async () => {
    vi.mocked(accountsApi.listProjectsOn).mockResolvedValue({ projects: [] })
    renderList()
    await vi.waitFor(() => expect(accountsApi.listProjectsOn).toHaveBeenCalled())
    vi.mocked(accountsApi.listProjectsOn).mockResolvedValue({ projects: [{ instanceId: 'inst-ann', projectId: 'p1', name: 'Shop', ownerEmail: 'ann@example.com', open: true }] })
    await handlers.get(PROJECT_PEOPLE_CHANGED)!({})
    expect(await screen.findByRole('link', { name: 'Open Shop' })).toBeDefined()
    vi.mocked(accountsApi.listProjectsOn).mockResolvedValue({ projects: [] })
    await handlers.get(PROJECT_PEOPLE_CHANGED)!({})
    await vi.waitFor(() => expect(screen.queryByRole('link', { name: 'Open Shop' })).toBeNull())
  })

  it('says why the list could not be read, and lists the projects once Try again reads them', async () => {
    vi.mocked(accountsApi.listProjectsOn).mockRejectedValueOnce(Object.assign(new Error('x'), { isAxiosError: true, response: { status: 503, data: { error: 'Mongo is down' } } })).mockResolvedValue({ projects: [{ instanceId: 'inst-ann', projectId: 'p1', name: 'Shop', ownerEmail: 'ann@example.com', open: true }] })
    renderList()
    await saysItCouldNotRead('list of the projects you are on', 'Mongo is down', () => screen.findByRole('link', { name: 'Open Shop' }))
  })
})
