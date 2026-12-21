import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { InstanceUpdates } from './InstanceUpdates'
import { api } from '../../../api/client'
import type { ReleaseFinding } from '../api/dependencies'
import { saysItCouldNotRead } from '../../../test/read-failed'

vi.mock('../../../api/client', async (importOriginal) => (await import('../../../test/mocked-api')).mockedApi(importOriginal, 'get', 'put'))

const show = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><InstanceUpdates /></QueryClientProvider>)

const releases = [
  { imageTag: 'c3', version: 'v2026.10.26', servedAt: '2026-10-26T00:00:00.000Z', running: false, current: true, choosable: true, notes: 'Shipped and released from c3 after v2026.10.25: release-live.' },
  { imageTag: 'b2', version: 'v2026.10.25', servedAt: '2026-10-25T00:00:00.000Z', running: true, current: false, choosable: false, hotfix: true },
  { imageTag: 'a1', version: 'v2026.10.24', servedAt: '2026-10-24T00:00:00.000Z', running: false, current: false, choosable: true },
]

describe('an instance\'s updates in Settings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(api.get).mockResolvedValue({ data: { auto: false, picked: 'b2', running: 'b2', previous: 'a1', current: 'c3', target: 'b2', releases } })
  })

  it('says what runs, offers newer releases and the one before, and marks hotfixes', async () => {
    show()
    expect(await screen.findByText('v2026.10.25', { selector: '.font-mono.text-slate-200' })).toBeInTheDocument()
    expect(within(screen.getByTestId('release-v2026.10.25')).getByText('Hotfix')).toBeInTheDocument()
    expect(within(screen.getByTestId('release-v2026.10.25')).queryByRole('button')).toBeNull()
    expect(within(screen.getByTestId('release-v2026.10.26')).getByRole('button', { name: 'Move to this version' })).toBeInTheDocument()
    expect(within(screen.getByTestId('release-v2026.10.24')).getByRole('button', { name: 'Go back to this version' })).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: /Update automatically/ })).not.toBeChecked()
  })

  it('moves to a release and says it is moving there', async () => {
    vi.mocked(api.put).mockResolvedValue({ data: { auto: false, picked: 'c3', running: 'b2', previous: 'a1', current: 'c3', target: 'c3', releases, checking: 'instance-self-upgrade-x' } })
    show()
    fireEvent.click(within(await screen.findByTestId('release-v2026.10.26')).getByRole('button', { name: 'Move to this version' }))
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/instance-updates', { version: 'v2026.10.26' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Moving to v2026.10.26')
  })

  it('switches automatic updates on', async () => {
    vi.mocked(api.put).mockResolvedValue({ data: { auto: true, running: 'b2', previous: 'a1', current: 'c3', target: 'c3', releases, checking: 'instance-self-upgrade-y' } })
    show()
    fireEvent.click(await screen.findByRole('checkbox', { name: /Update automatically/ }))
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/instance-updates', { auto: true }))
    expect(await screen.findByRole('checkbox', { name: /Update automatically/ })).toBeChecked()
  })

  it('shows nothing where the instance takes no updates from root', async () => {
    vi.mocked(api.get).mockRejectedValue(Object.assign(new Error('404'), { isAxiosError: true, response: { status: 404 } }))
    const { container } = show()
    await waitFor(() => expect(api.get).toHaveBeenCalled())
    expect(container).toBeEmptyDOMElement()
  })

  const releaseCarries = (findings: ReleaseFinding[]) => vi.mocked(api.get).mockImplementation(async (url: string) => (url === '/instance-updates/findings'
    ? { data: { release: 'v2026.10.25', findings } }
    : { data: { auto: false, picked: 'b2', running: 'b2', previous: 'a1', current: 'c3', target: 'b2', releases } }))

  it('says it could not read the instance\'s updates rather than only the error, and shows them once Try again reads them', async () => {
    vi.mocked(api.get).mockRejectedValueOnce(new Error('Request failed with status code 500'))
    show()
    await saysItCouldNotRead('updates', 'Request failed with status code 500', () => screen.findByTestId('instance-updates'))
  })

  it('says it could not read the advisories of the release it runs rather than leaving them out, and shows them once Try again reads them', async () => {
    let failed = false
    vi.mocked(api.get).mockImplementation(async (url: string) => {
      if (url !== '/instance-updates/findings') return { data: { auto: false, picked: 'b2', running: 'b2', previous: 'a1', current: 'c3', target: 'b2', releases } }
      if (!failed) { failed = true; throw new Error('Request failed with status code 502') }
      return { data: { release: 'v2026.10.25', findings: [{ key: 'koala:seroval@1.6.7|GHSA-x', component: { name: 'seroval', version: '1.6.7', kind: 'npm' }, advisory: { id: 'GHSA-x' }, state: 'due', fix: '1.6.8', fixedBy: 'v2026.10.26' }] } }
    })
    show()
    await saysItCouldNotRead('advisories for the release it runs', 'Request failed with status code 502', () => screen.findByTestId('release-advisories'))
  })

  it('says which advisories the release it runs carries, and which newer release fixes them', async () => {
    releaseCarries([
      { key: 'koala:seroval@1.6.7|GHSA-x', component: { name: 'seroval', version: '1.6.7', kind: 'npm' }, advisory: { id: 'GHSA-x', severity: 'high' }, state: 'due', fix: '1.6.8', fixedBy: 'v2026.10.26' },
    ])
    show()
    const advisories = await screen.findByTestId('release-advisories')
    expect(advisories).toHaveTextContent('Your release, v2026.10.25, has 1 known advisory; v2026.10.26 fixes it.')
    expect(advisories).toHaveTextContent('seroval@1.6.7: GHSA-x (high) · Update due · fixed in v2026.10.26')
  })

  it('lists one package\'s advisory found in two places of the release as two lines, each saying where', async () => {
    const warned = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    releaseCarries([
      { key: 'koala:ws@8.21.3#apps/backend|GHSA-x', component: { name: 'ws', version: '8.21.3', kind: 'npm', in: 'koala', where: 'apps/backend' }, advisory: { id: 'GHSA-x' }, state: 'waiting' },
      { key: 'caddy:ws@8.21.3|GHSA-x', component: { name: 'ws', version: '8.21.3', kind: 'npm', in: 'caddy' }, advisory: { id: 'GHSA-x' }, state: 'waiting' },
    ])
    show()
    const advisories = await screen.findByTestId('release-advisories')
    expect(advisories).toHaveTextContent('ws@8.21.3 on apps/backend: GHSA-x')
    expect(advisories).toHaveTextContent('ws@8.21.3 in caddy: GHSA-x')
    expect(warned.mock.calls.filter((call) => String(call[0]).includes('same key'))).toEqual([])
    warned.mockRestore()
  })

  it('says the instance stays on its release when Koala now runs one that cannot run its data, and offers no move to it', async () => {
    const withdrawn = { at: '2026-11-18T00:00:00.000Z', by: 'root rolled back to v2026.10.30' }
    const rows = [
      { imageTag: 'c3', version: 'v2026.11.17', servedAt: '2026-11-17T00:00:00.000Z', running: true, current: false, choosable: false, withdrawn },
      { imageTag: 'a1', version: 'v2026.10.30', servedAt: '2026-10-30T00:00:00.000Z', running: false, current: true, choosable: false },
    ]
    vi.mocked(api.get).mockResolvedValue({ data: { auto: true, running: 'c3', current: 'a1', target: 'c3', runningWithdrawn: withdrawn, heldByData: { version: 'v2026.10.30', needs: 1 }, releases: rows } })
    show()
    expect(await screen.findByTestId('held-by-data')).toHaveTextContent('Your instance stays on v2026.11.17: Koala now runs v2026.10.30, which cannot run this instance\'s data, since a later release moved it forward for good (data version 1). It moves again once Koala runs a release that can.')
    expect(screen.queryByRole('button', { name: /^Move to v2026.10.30/ })).toBeNull()
  })

  it('says the release it runs was withdrawn, marks it, and offers the one Koala runs', async () => {
    const withdrawn = { at: '2026-10-27T00:00:00.000Z', by: 'root rolled back to v2026.10.24' }
    const rows = [
      { imageTag: 'c3', version: 'v2026.10.26', servedAt: '2026-10-26T00:00:00.000Z', running: true, current: false, choosable: false, withdrawn },
      { imageTag: 'a1', version: 'v2026.10.24', servedAt: '2026-10-24T00:00:00.000Z', running: false, current: true, choosable: true },
    ]
    vi.mocked(api.get).mockResolvedValue({ data: { auto: false, picked: 'c3', running: 'c3', current: 'a1', target: 'c3', runningWithdrawn: withdrawn, releases: rows } })
    vi.mocked(api.put).mockResolvedValue({ data: { auto: false, picked: 'a1', running: 'c3', current: 'a1', target: 'a1', runningWithdrawn: withdrawn, releases: rows, checking: 'instance-self-upgrade-z' } })
    show()
    expect(await screen.findByTestId('running-withdrawn')).toHaveTextContent('v2026.10.26 was withdrawn when root rolled back to v2026.10.24')
    expect(within(screen.getByTestId('release-v2026.10.26')).getByText('Withdrawn')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Move to v2026.10.24, which Koala runs' }))
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/instance-updates', { version: 'v2026.10.24' }))
  })
})
