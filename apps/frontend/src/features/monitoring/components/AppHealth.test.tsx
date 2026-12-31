import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as monitoringApi from '../api/monitoring'
import type { AppHealthView } from '../api/monitoring'
import { AppHealth } from './AppHealth'
import { saysItCouldNotRead } from '../../../test/read-failed'

vi.mock('./Chart', () => ({ Chart: ({ title }: { title: string }) => <figure aria-label={title} /> }))
vi.mock('../api/monitoring', async (orig) => ({
  ...(await orig<typeof monitoringApi>()),
  getAppHealth: vi.fn(),
  removeAlertRule: vi.fn(async () => undefined),
}))

const history = { days: 10, kept: 10, applied: true, can: ['change'] as 'change'[] }

const view: AppHealthView = {
  app: { id: 'books', name: 'Books', clusterId: 'machine-koala', clusterName: 'machine-koala', state: 'ok', reasons: [], numbers: { uptimeDay: 1, responseSeconds: 0.2, requestsPerSecond: 3 }, memoryShare: 0.1, cpuShare: 0.02 },
  lines: ['Books is healthy.', 'Its requests are not counted on this cluster yet.'],
  range: '24h',
  series: [{ chart: 'up', points: [[1, 1]] }, { chart: 'memoryShare', points: [[1, 0.1]] }],
  markers: [{ at: new Date().toISOString(), label: 'deployed abcdef12' }],
  firing: [],
  episodes: [{ id: 'e1', clusterId: 'machine-koala', key: 'k', name: 'AppProbeDown', summary: 'Books is not answering', about: { kind: 'app', deploymentId: 'books' }, startedAt: new Date(Date.now() - 3_600_000).toISOString(), resolvedAt: new Date().toISOString() }],
  rules: [{ id: 'r1', deploymentId: 'books', clusterId: 'machine-koala', appName: 'Books', summary: 'Books: Books has not answered for 5 minutes', spec: { kind: 'down', threshold: 0, forMinutes: 5 }, createdAt: 'then' }],
  history,
}

const show = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <AppHealth deploymentId="books" />
  </QueryClientProvider>,
)

describe('an app\'s health', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(monitoringApi.getAppHealth).mockResolvedValue(view)
  })

  it('shows what Koala reads, its charts and its alerts, links the cluster it runs on, and removes a rule after a confirm', async () => {
    show()
    expect(await screen.findByText('Books is healthy.')).toBeInTheDocument()
    expect(screen.getByRole('figure', { name: 'Answering' })).toBeInTheDocument()
    expect(screen.getByText('Dashed lines: deployed abcdef12.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Open in Grafana/ })).toHaveAttribute('href', expect.stringContaining('/clusters/machine-koala/proxy/grafana/'))
    expect(screen.getByRole('link', { name: 'on machine-koala' })).toHaveAttribute('href', '#/machines/machine-koala/details')
    expect(screen.getByRole('list', { name: 'Alert history' })).toHaveTextContent('Books is not answering')

    fireEvent.click(screen.getByRole('button', { name: /Remove/ }))
    expect(monitoringApi.removeAlertRule).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Remove it' }))
    await waitFor(() => expect(monitoringApi.removeAlertRule).toHaveBeenCalledWith('r1'))
  })

  it('lists what is firing on it now, with what is wrong and since when', async () => {
    vi.mocked(monitoringApi.getAppHealth).mockResolvedValue({ ...view, firing: [
      { key: 'down', name: 'AppProbeDown', summary: 'Books is not answering', about: { kind: 'app', deploymentId: 'books' }, severity: 'critical', clusterId: 'machine-koala', since: new Date(Date.now() - 3_600_000).toISOString() },
      { key: 'disk', name: 'DiskFilling', summary: 'The disk Books is on is filling up', about: { kind: 'cluster' }, severity: 'warning', clusterId: 'machine-koala' },
    ] })
    show()
    const firing = within(await screen.findByRole('list', { name: 'Firing alerts' })).getAllByRole('listitem')
    expect(firing.map((one) => one.textContent)).toEqual(['Books is not answeringsince 1h ago', 'The disk Books is on is filling up'])
  })

  it('keeps an alert when the person thinks better of removing it', async () => {
    show()
    fireEvent.click(await screen.findByRole('button', { name: /Remove/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }))
    expect(screen.queryByRole('button', { name: 'Remove it' })).toBeNull()
    expect(screen.getByRole('list', { name: 'Alerts set' })).toHaveTextContent('Books has not answered for 5 minutes')
    expect(monitoringApi.removeAlertRule).not.toHaveBeenCalled()
  })

  it('names itself no second time and offers no way back of its own, which the page it is on has', async () => {
    show()
    await screen.findByText('Books is healthy.')
    expect(screen.queryByRole('heading', { name: 'Books' })).toBeNull()
    expect(screen.queryByRole('link', { name: '← Apps' })).toBeNull()
  })

  it('offers Grafana only to whoever owns the cluster the app is on', async () => {
    vi.mocked(monitoringApi.getAppHealth).mockResolvedValue({ ...view, history: { ...history, can: [] } })
    show()
    expect(await screen.findByText('Books is healthy.')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Open in Grafana/ })).toBeNull()
  })

  it('says why an app\'s monitoring could not be read, and shows it once Try again reads it', async () => {
    const refused = Object.assign(new Error('Request failed with status code 503'), { response: { status: 503, data: { error: 'Prometheus on machine-koala is not answering since 09:00: its pod is not ready' } } })
    vi.mocked(monitoringApi.getAppHealth).mockRejectedValueOnce(refused)
    show()
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.queryByTestId('app-health')).toBeNull()
    await saysItCouldNotRead('monitoring', 'Prometheus on machine-koala is not answering since 09:00: its pod is not ready', () => screen.findByTestId('app-health'))
  })

  it('asks for another range when one is picked', async () => {
    show()
    fireEvent.click(await screen.findByRole('button', { name: 'Week' }))
    await waitFor(() => expect(monitoringApi.getAppHealth).toHaveBeenCalledWith('books', '7d'))
  })
})
