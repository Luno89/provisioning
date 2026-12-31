import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import RootAdmin from './RootAdmin'
import { api } from '../../../api/client'
import { saysItCouldNotRead } from '../../../test/read-failed'

vi.mock('../../../api/client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../api/client')>()
  return { ...original, api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() } }
})

const PEOPLE = [
  { id: 'ana', email: 'ana@example.com', isAdmin: true, createdAt: '2026-09-01T00:00:00.000Z' },
  { id: 'bob', email: 'bob@example.com', isAdmin: false, createdAt: '2026-10-01T00:00:00.000Z', instance: { name: 'bob', status: 'ready', url: 'https://bob.koala.dev' } },
  { id: 'cy', email: 'cy@example.com', isAdmin: false, createdAt: '2026-10-02T00:00:00.000Z', instance: { name: 'cy', status: 'ready', url: 'https://cy.koala.dev', version: 'v2026.10.25', autoUpdates: false } },
  { id: 'di', email: 'di@example.com', isAdmin: false, createdAt: '2026-10-03T00:00:00.000Z', removal: { startedAt: 'now', requestedBy: 'ana', state: { state: 'running', done: ['instance'] }, steps: ['instance', 'mesh', 'records'] } },
]

const DEPENDENCIES = {
  check: {
    checkedAt: '2026-10-29T03:00:00.000Z',
    releases: [{ release: 'aaa', label: 'v2026.10.23', instances: ['cy'], root: false, components: 1450, inventory: true }, { release: 'bbb', label: 'v2026.10.29', instances: [], root: true, components: 1452, inventory: true }],
    components: [
      { name: 'k3s', version: 'v1.36.4+k3s1', kind: 'binary', dev: false, checked: true, publishedAt: '2026-09-01T00:00:00.000Z' },
      { name: 'mongo', version: '7', kind: 'image', dev: false, checked: false },
      { name: 'vite', version: '8.0.16', kind: 'npm', in: 'koala', dev: true, checked: true },
    ],
    problems: [],
  },
  findings: [
    { key: 'k', component: { name: 'k3s', version: 'v1.36.4+k3s1', kind: 'binary' }, advisory: { id: 'GO-k3s', severity: 'critical' }, state: 'waiting', fix: '1.36.5+k3s1', takeOn: '2026-11-08', releases: ['v2026.10.23', 'v2026.10.29'], instances: ['cy'], firstSeenAt: '2026-10-29T03:00:00.000Z' },
    { key: 's', component: { name: 'seroval', version: '1.6.7', kind: 'npm', in: 'koala' }, advisory: { id: 'GHSA-seroval', severity: 'high', summary: 'array length trusted' }, state: 'due', fix: '1.6.8', fixPublishedAt: '2026-09-29T00:00:00.000Z', releases: ['v2026.10.23'], instances: ['cy'], firstSeenAt: '2026-10-29T03:00:00.000Z' },
  ],
}

const MAIL = {
  checking: false,
  report: {
    check: { domain: 'koala.dev', host: 'mail.koala.dev', ip: '203.0.113.7', checkedAt: '2026-10-30T03:00:00.000Z' },
    lines: [
      { mark: 'ok', said: 'mail.koala.dev points at 203.0.113.7' },
      { mark: 'problem', said: '203.0.113.7 reverses to vps-1.vps.ovh.us, not mail.koala.dev; set its PTR to mail.koala.dev' },
      { mark: 'unknown', said: 'Barracuda does not answer for its own test address 127.0.0.2 through this resolver, so its silence about 203.0.113.7 proves nothing' },
    ],
    problems: ['203.0.113.7 reverses to vps-1.vps.ovh.us, not mail.koala.dev; set its PTR to mail.koala.dev'],
  },
}

const MONITORING = { attention: [], apps: [], clusters: [], firing: [], checkedAt: '2026-10-30T03:00:00.000Z' }

const KOALA = {
  state: 'ok', reasons: [], numbers: {}, services: ['koala-backend'], lines: ['Root is healthy.'],
  telemetry: { collector: true, tempo: true }, checkedAt: '2026-10-30T03:00:00.000Z',
}

const failingOnce = (failing: string, error: Error) => {
  const answers = vi.mocked(api.get).getMockImplementation()!
  vi.mocked(api.get).mockImplementation(async (url: string, ...rest: unknown[]) => {
    if (url === failing) {
      vi.mocked(api.get).mockImplementation(answers)
      throw error
    }
    return answers(url, ...rest as [])
  })
}

const renderPage = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><RootAdmin onLogout={() => {}} /></QueryClientProvider>)
}

describe('the frame of root\'s admin area', () => {
  it('is Koala\'s own: its mark, its title as the page\'s heading, what the page is for, its sections and Sign out', () => {
    const onLogout = vi.fn()
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RootAdmin onLogout={onLogout} /></QueryClientProvider>)
    expect(screen.getByRole('img', { name: /^Koala/ })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: 'Koala admin' })).toBeInTheDocument()
    expect(screen.getByText('Who has an account on this Koala home server, what it depends on, its mail and its health.')).toBeInTheDocument()
    expect(within(screen.getByRole('navigation', { name: 'Sections' })).getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')])).toEqual([['People', '#/admin'], ['Dependencies', '#/dependencies'], ['Mail', '#/mail'], ['Health', '#/monitoring']])
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(onLogout).toHaveBeenCalledTimes(1)
  })
})

describe('root\'s admin area', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(api.get).mockImplementation(async (url: string) => {
      if (url === '/admin/people') return { data: { people: PEOPLE } }
      if (url === '/admin/people/bob/removal') return { data: { email: 'bob@example.com', blockers: [] } }
      if (url === '/admin/invites') return { data: [{ id: 'c1', createdBy: 'ana', createdAt: '2026-10-01T00:00:00.000Z', expiresAt: '2026-10-15T00:00:00.000Z', expired: true }] }
      if (url === '/instances/dependencies') return { data: DEPENDENCIES }
      if (url === '/instances/mail-reputation') return { data: MAIL }
      if (url === '/admin/security-mail') return { data: { unsent: [{ id: 'm1', to: 'bob@example.com', subject: 'Your Koala password was changed', at: '2026-10-30T03:00:00.000Z', attempts: 2, why: 'connect ECONNREFUSED', trying: true }], unrecorded: [] } }
      if (url === '/admin/project-invites') return { data: { accounts: 5, perHour: 10, people: [] } }
      if (url === '/monitoring') return { data: MONITORING }
      if (url === '/monitoring/koala') return { data: KOALA }
      if (url === '/notifications') return { data: { email: 'all', available: { ok: true }, address: 'ana@example.com' } }
      if (url === '/notifications/push') return { data: { publicKey: 'BAEC_w', devices: [] } }
      throw new Error(`unexpected ${url}`)
    })
    vi.mocked(api.post).mockResolvedValue({ data: { id: 'c2', code: 'efgh5678', createdBy: 'ana', createdAt: '2026-10-20T00:00:00.000Z', expiresAt: '2026-11-03T00:00:00.000Z', expired: false } })
    vi.mocked(api.delete).mockResolvedValue({ data: { state: { state: 'running', done: [] } } })
  })

  it('lists every account with where its instance runs, root\'s removal progress and the invites', async () => {
    renderPage()
    expect(await screen.findByTestId('instance-bob')).toHaveTextContent('bob on their own machine: running')
    expect(screen.getByTestId('instance-cy')).toHaveTextContent('cy on their own machine: running v2026.10.25, updates by hand')
    expect(screen.getByText('removing its machines from the mesh (2 of 3)')).toBeInTheDocument()
    expect(await screen.findByText('Expired')).toBeInTheDocument()
    expect(screen.queryByText('abcd1234')).toBeNull()
  })

  it('says what happens to the instance before removing the account', async () => {
    renderPage()
    await screen.findByTestId('instance-bob')
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove…' })[1]!)
    expect(await screen.findByText(/Their instance bob is let go of here/)).toBeInTheDocument()
    fireEvent.change(screen.getByRole('textbox', { name: /to remove this account/ }), { target: { value: 'bob@example.com' } })
    fireEvent.click(screen.getByRole('button', { name: 'Remove account' }))
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith('/admin/people/bob', { data: { confirm: 'bob@example.com' } }))
  })

  it('makes an invite', async () => {
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Generate invite' }))
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/admin/invites', {}))
    expect(await screen.findByTestId('new-invite')).toHaveTextContent('efgh5678')
    expect(screen.getByTestId('new-invite')).toHaveTextContent('It will not be shown again.')
  })

  it('shows Koala\'s dependencies with what is due first, and checks again on asking', async () => {
    vi.mocked(api.post).mockResolvedValue({ data: DEPENDENCIES })
    renderPage()
    const due = await screen.findByTestId('finding-GHSA-seroval')
    expect(due).toHaveTextContent('Update due')
    expect(due).toHaveTextContent('npm run deps:update -- seroval')
    expect(screen.getByTestId('finding-GO-k3s')).toHaveTextContent('can be taken on 2026-11-08')
    const order = screen.getAllByTestId(/^finding-/).map((element) => element.getAttribute('data-testid'))
    expect(order).toEqual(['finding-GHSA-seroval', 'finding-GO-k3s'])
    expect(screen.getByText('1 due · 1 waiting · 0 without a fix')).toBeInTheDocument()
    fireEvent.change(screen.getByRole('combobox', { name: 'Show advisories' }), { target: { value: 'waiting' } })
    expect(screen.queryByTestId('finding-GHSA-seroval')).toBeNull()
    expect(screen.getByText('not checked by OSV')).toBeInTheDocument()
    expect(screen.queryByText('vite')).toBeNull()
    fireEvent.click(within(screen.getByRole('region', { name: 'Koala\'s dependencies' })).getByRole('button', { name: /Check now/ }))
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/instances/dependencies/check', {}))
  })

  it('shows root\'s mail and checks it again on asking', async () => {
    vi.mocked(api.post).mockResolvedValueOnce({ data: { ...MAIL, checking: true } })
    renderPage()
    const section = await screen.findByRole('region', { name: 'Root\'s mail' })
    expect(await within(section).findByLabelText('to fix')).toBeInTheDocument()
    expect(section).toHaveTextContent('reverses to vps-1.vps.ovh.us, not mail.koala.dev')
    expect(within(section).getByLabelText('could not be checked').closest('li')).toHaveTextContent('Barracuda')
    expect(section).toHaveTextContent('for 203.0.113.7')
    fireEvent.click(within(section).getByRole('button', { name: /Check now/ }))
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/instances/mail-reputation/check', {}))
    expect(await within(section).findByText('Checking…')).toBeInTheDocument()
  })

  it('shows the security emails root could not send', async () => {
    renderPage()
    expect(await screen.findByRole('region', { name: 'Security emails not sent' })).toHaveTextContent('bob@example.com was not told "Your Koala password was changed": connect ECONNREFUSED')
  })

  it('says it could not read root\'s clusters, with Try again, rather than only the error, and reads them again on asking', async () => {
    failingOnce('/monitoring', new Error('Request failed with status code 502'))
    renderPage()
    await saysItCouldNotRead('clusters', 'Request failed with status code 502', () => screen.findByText('Root\'s cluster is not answering, so its health cannot be read.'))
  })

  it('says it could not read what root reports about itself, with Try again, and shows it once it reads it', async () => {
    failingOnce('/monitoring/koala', new Error('Request failed with status code 503'))
    renderPage()
    await saysItCouldNotRead('report about itself', 'Request failed with status code 503', () => screen.findByTestId('koala-state'))
  })
})
