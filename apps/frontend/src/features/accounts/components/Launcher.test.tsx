import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Launcher } from './Launcher'
import * as accountsApi from '../api'
import { INSTANCE_GO_URL } from '../../instances'
import { PROJECT_PEOPLE_CHANGED } from '../../projects'
import { socketHandlers as handlers } from '../../../test/socket-events'
import type { SharedWithYou } from '../types'
import { replacedLocation } from '../../../test/location'
import { saysItCouldNotRead } from '../../../test/read-failed'

vi.mock('../../platform/stores/socket', () => import('../../../test/socket-events'))

vi.mock('../api', async (orig) => ({
  ...(await orig<typeof accountsApi>()),
  listProjectsOn: vi.fn(),
  leaveShare: vi.fn(),
}))

const shop = { instanceId: 'inst-ann', projectId: 'p1', name: 'Shop', ownerEmail: 'ann@example.com', open: true as const }
const odoo = { instanceId: 'inst-ann', app: 'odoo-1', name: 'Shop Odoo', address: 'https://shop.ann.example', ownerEmail: 'ann@example.com', open: true as const }
const garden = { instanceId: 'inst-dee', projectId: 'p9', name: 'Garden', ownerEmail: 'dee@example.com', open: false as const, offlineSince: '2026-12-18T09:00:00.000Z' }
const nothing: SharedWithYou = { projects: [], apps: [] }

const stood = replacedLocation()
const { assign } = stood

const renderLauncher = (props: { refused?: boolean; goStraight?: boolean } = {}) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <Launcher {...props} />
  </QueryClientProvider>,
)

describe('the launcher at root', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    stood.install()
  })
  afterEach(() => { stood.restore() })

  it('shows every project and app shared with the person, grouped by whose Koala they are on, each opening straight in', async () => {
    vi.mocked(accountsApi.listProjectsOn).mockResolvedValue({ projects: [shop, garden], apps: [odoo] })
    renderLauncher()
    const ann = await screen.findByRole('group', { name: 'ann@example.com\'s Koala' })
    expect(within(ann).getByRole('link', { name: 'Open Shop' }).getAttribute('href')).toBe(`${INSTANCE_GO_URL}?project=p1`)
    expect(within(ann).getByRole('link', { name: 'Open Shop Odoo' }).getAttribute('href')).toBe('https://shop.ann.example')
    const dee = screen.getByRole('group', { name: 'dee@example.com\'s Koala' })
    expect(within(dee).queryByRole('link')).toBeNull()
    expect(within(dee).getByTestId('koala-offline').textContent).toMatch(/^Offline since .+$/)
    expect(within(dee).getByText('The owner\'s Koala is offline; it opens when it is back.')).toBeDefined()
    expect(assign).not.toHaveBeenCalled()
  })

  it('draws each thing shared as a card saying what it is, with Open as its main action and Leave beside it, under one heading it leaves out where its page already has it', async () => {
    vi.mocked(accountsApi.listProjectsOn).mockResolvedValue({ projects: [shop], apps: [odoo] })
    const { unmount } = renderLauncher()
    expect(await screen.findByRole('heading', { level: 2, name: 'Shared with you' })).toBeInTheDocument()
    const tiles = within(screen.getByRole('group', { name: 'ann@example.com\'s Koala' })).getAllByRole('listitem')
    expect(tiles.map((tile) => within(tile).getByTestId('shared-kind').textContent)).toEqual(['Project', 'App'])
    for (const [tile, name] of [[tiles[0]!, 'Shop'], [tiles[1]!, 'Shop Odoo']] as const) {
      const open = within(tile).getByRole('link', { name: `Open ${name}` })
      expect(open.textContent).toBe('Open')
      expect(open.className).toContain('bg-[var(--leaf-stem)]')
      expect(within(tile).getByRole('button', { name: `Leave ${name}` }).textContent).toBe('Leave')
    }
    unmount()
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <Launcher headed={false} />
      </QueryClientProvider>,
    )
    expect(await screen.findByRole('link', { name: 'Open Shop' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Shared with you' })).toBeNull()
  })

  it('goes straight to the one thing shared with someone landing with no Koala of their own, and never when only listing', async () => {
    vi.mocked(accountsApi.listProjectsOn).mockResolvedValue({ projects: [], apps: [odoo] })
    renderLauncher({ goStraight: true })
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith('https://shop.ann.example'))
    expect(await screen.findByRole('status')).toHaveProperty('textContent', 'Opening Shop Odoo…')
    assign.mockClear()
    renderLauncher()
    expect(await screen.findAllByRole('link', { name: 'Open Shop Odoo' })).toHaveLength(1)
    expect(assign).not.toHaveBeenCalled()
  })

  it('lets the person leave a project, saying why root refused, and lists it no more once root has taken them off', async () => {
    vi.mocked(accountsApi.listProjectsOn).mockResolvedValue({ projects: [shop], apps: [] })
    vi.mocked(accountsApi.leaveShare).mockRejectedValueOnce(Object.assign(new Error('x'), { isAxiosError: true, response: { status: 503, data: { error: 'Mongo is down' } } }))
    renderLauncher()
    fireEvent.click(await screen.findByRole('button', { name: 'Leave Shop' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Shop could not be left: Mongo is down')
    vi.mocked(accountsApi.leaveShare).mockResolvedValueOnce(undefined)
    vi.mocked(accountsApi.listProjectsOn).mockResolvedValue(nothing)
    fireEvent.click(screen.getByRole('button', { name: 'Leave Shop' }))
    await vi.waitFor(() => expect(screen.queryByRole('link', { name: 'Open Shop' })).toBeNull())
    expect(accountsApi.leaveShare).toHaveBeenLastCalledWith('inst-ann', { kind: 'project', id: 'p1' })
  })

  it('lets the person leave an app shared with them on its own, and offers no leaving of an app that comes with a project', async () => {
    vi.mocked(accountsApi.listProjectsOn).mockResolvedValue({ projects: [shop], apps: [odoo, { ...odoo, app: 'wp-1', name: 'Shop site', projectId: 'p1' }] })
    vi.mocked(accountsApi.leaveShare).mockResolvedValueOnce(undefined)
    renderLauncher()
    fireEvent.click(await screen.findByRole('button', { name: 'Leave Shop Odoo' }))
    await vi.waitFor(() => expect(accountsApi.leaveShare).toHaveBeenLastCalledWith('inst-ann', { kind: 'app', id: 'odoo-1' }))
    expect(screen.queryByRole('button', { name: 'Leave Shop site' })).toBeNull()
  })

  it('tells the person that whoever shares a Koala with them sees when and from where they sign in to it', async () => {
    vi.mocked(accountsApi.listProjectsOn).mockResolvedValue({ projects: [shop, garden], apps: [] })
    renderLauncher()
    expect(await screen.findByText('The owner of each Koala sees when, and from which device and address, you sign in to it. Each sign-in stays visible to them for a year, also after you leave.')).toBeInTheDocument()
  })

  it('shows nothing when nothing is shared with the person', async () => {
    vi.mocked(accountsApi.listProjectsOn).mockResolvedValue(nothing)
    const { container } = renderLauncher()
    await vi.waitFor(() => expect(accountsApi.listProjectsOn).toHaveBeenCalled())
    expect(container.textContent).toBe('')
  })

  it('says a Koala did not let them in, when one sent them here, and never sends them on from there', async () => {
    vi.mocked(accountsApi.listProjectsOn).mockResolvedValue({ projects: [shop], apps: [] })
    renderLauncher({ refused: true, goStraight: true })
    expect((await screen.findByRole('status')).textContent).toBe('That Koala did not let you in: you are not on any of its projects.')
    expect(await screen.findByRole('link', { name: 'Open Shop' })).toBeDefined()
    expect(assign).not.toHaveBeenCalled()
  })

  it('reads the list again when root says who is on a project changed, so a project shared with them appears and one they were taken off goes', async () => {
    vi.mocked(accountsApi.listProjectsOn).mockResolvedValue(nothing)
    renderLauncher()
    await vi.waitFor(() => expect(accountsApi.listProjectsOn).toHaveBeenCalled())
    vi.mocked(accountsApi.listProjectsOn).mockResolvedValue({ projects: [shop], apps: [] })
    await handlers.get(PROJECT_PEOPLE_CHANGED)!({})
    expect(await screen.findByRole('link', { name: 'Open Shop' })).toBeDefined()
    vi.mocked(accountsApi.listProjectsOn).mockResolvedValue(nothing)
    await handlers.get(PROJECT_PEOPLE_CHANGED)!({})
    await vi.waitFor(() => expect(screen.queryByRole('link', { name: 'Open Shop' })).toBeNull())
  })

  it('says it could not read what is shared with the person, and lists it once Try again reads it', async () => {
    vi.mocked(accountsApi.listProjectsOn).mockRejectedValueOnce(Object.assign(new Error('x'), { isAxiosError: true, response: { status: 503, data: { error: 'Mongo is down' } } }))
    vi.mocked(accountsApi.listProjectsOn).mockResolvedValue({ projects: [shop, garden], apps: [] })
    renderLauncher()
    await saysItCouldNotRead('list of what is shared with you', 'Mongo is down', () => screen.findByRole('link', { name: 'Open Shop' }))
  })
})
