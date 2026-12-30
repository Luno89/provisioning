import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as monitoringApi from '../../monitoring/api/monitoring'
import * as infrastructureApi from '../api/infrastructure'
import * as runningApi from '../api/running'
import * as provisioningApi from '../api/provisioning'
import * as clustersApi from '../api/clusters'
import type { AlertRule, ClusterRow, Overview } from '../../monitoring/api/monitoring'
import type { ClusterContents, InfrastructureOverview } from '../api/infrastructure'
import { ShellContextInstance, type ShellContext } from '../hooks/shell-context'
import { useShellStore } from '../../platform/stores/shell'
import { saysItCouldNotRead } from '../../../test/read-failed'

const params: { tab?: string; kind?: string; id?: string } = {}
vi.mock('@tanstack/react-router', () => ({ useParams: () => params }))
vi.mock('../../monitoring/components/Chart', () => ({ Chart: ({ title }: { title: string }) => <figure aria-label={title} /> }))
vi.mock('../../monitoring/api/monitoring', async (orig) => ({
  ...(await orig<typeof monitoringApi>()),
  getOverview: vi.fn(),
  getAlerts: vi.fn(),
  getAppHealth: vi.fn(),
  getClusterHealth: vi.fn(),
  setHistoryDays: vi.fn(async (_id: string, days: number) => ({ days, applied: false, can: ['change'] as 'change'[] })),
  removeAlertRule: vi.fn(async () => undefined),
}))
vi.mock('../api/infrastructure', async (orig) => ({
  ...(await orig<typeof infrastructureApi>()),
  getInfrastructure: vi.fn(),
  getClusterContents: vi.fn(),
  clearFailures: vi.fn(async (ids?: string[]) => ids?.length ?? 2),
}))
vi.mock('../api/running', async (orig) => ({
  ...(await orig<typeof runningApi>()),
  getRunning: vi.fn(async () => ({ items: [{ workflowId: 'run-1', kind: 'chat', title: 'Koala answering', since: new Date().toISOString(), opens: { kind: 'chat', id: 'c1' }, cancel: { via: 'run' } }], bench: { paused: true }, keeper: { paused: false, held: 0 } })),
}))
vi.mock('../../checks/api', async (orig) => ({
  ...(await orig<typeof import('../../checks/api')>()),
  getBench: vi.fn(async () => ({ settings: { enabled: false, idleMinutes: 15, fullEveryHours: 24 }, state: { benched: {} } })),
}))
vi.mock('../api/provisioning', async (orig) => ({
  ...(await orig<typeof provisioningApi>()),
  getProvisioning: vi.fn(async () => ({ setups: [{ id: 'provision-machine-koala~1', target: { kind: 'koala', clusterId: 'machine-koala' }, revision: 4, reason: 'revision', state: 'up', pieces: [], startedAt: '2026-11-18T10:00:00.000Z', endedAt: '2026-11-18T10:20:00.000Z' }], can: ['set-up-again'] })),
}))
vi.mock('../api/clusters', async (orig) => ({
  ...(await orig<typeof clustersApi>()),
  useGpuStatus: () => ({ isPending: false, data: { vendor: 'NVIDIA', hasGpu: true, totalCapacity: 2, totalAllocatable: 2, totalAllocated: 1, availableGpus: 1, devicePlugins: [], gpuPods: [] } }),
}))

const { ClusterPage } = await import('./ClusterPage')
const { AlertsWatched } = await import('../../monitoring/components/AlertsWatched')

const shell = {
  clusters: [
    { id: 'machine-koala', name: 'machine-koala', machineId: 'machine-koala', status: 'healthy' },
    { id: 'c2', name: 'edge', machineId: 'edge', status: 'healthy' },
  ],
  deployments: [
    { id: 'books', name: 'Books', appType: 'audiobookshelf', clusterId: 'machine-koala', status: 'running', url: 'http://books.local', listing: { checked: true, onCluster: true } },
    { id: 'shop', name: 'Shop', appType: 'odoo', clusterId: 'machine-koala', status: 'running', listing: { checked: true, onCluster: false } },
    { id: 'new', name: 'New', appType: 'wordpress', clusterId: 'c2', status: 'deploying', listing: { checked: false, why: 'edge is stopped until something runs on it' } },
  ],
  appsRead: true,
  providers: [],
  deployApp: vi.fn(),
  openClusterLogs: vi.fn(),
} as unknown as ShellContext

const shown = (page: ReactNode, context: ShellContext = shell) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <ShellContextInstance.Provider value={context}>{page}</ShellContextInstance.Provider>
  </QueryClientProvider>,
)

const showCluster = (id: string = 'machine-koala') => shown(<ClusterPage clusterId={id} />)

const refused = (error: string) => Object.assign(new Error('Request failed with status code 503'), { response: { status: 503, data: { error } } })

const cluster: ClusterRow = {
  id: 'machine-koala', name: 'machine-koala', state: 'warning', reasons: ['the disk is 95% full'],
  numbers: { nodes: 1, cpuShare: 0.3, memoryShare: 0.5, diskShare: 0.95 },
  history: { days: 10, kept: 10, applied: true, can: ['change'] as 'change'[] }, apps: 2, own: true,
}

const monitoring: Overview = {
  attention: [
    { subject: { kind: 'app', id: 'shop', name: 'Shop' }, state: 'down', reasons: ['it does not answer'] },
    { subject: { kind: 'cluster', id: cluster.id, name: cluster.name }, state: 'warning', reasons: ['the disk is 95% full'] },
  ],
  apps: [
    { id: 'shop', name: 'Shop', clusterId: cluster.id, clusterName: cluster.name, state: 'down', reasons: ['it does not answer'], numbers: { uptimeDay: 0.5 } },
    { id: 'books', name: 'Books', clusterId: cluster.id, clusterName: cluster.name, state: 'ok', reasons: [], numbers: { uptimeDay: 1, responseSeconds: 0.2, requestsPerSecond: 3 }, memoryShare: 0.1, cpuShare: 0.02 },
  ],
  clusters: [cluster],
  firing: [{ key: 'k', name: 'AppProbeDown', summary: 'Shop is not answering', about: { kind: 'app', deploymentId: 'shop' }, severity: 'warning', clusterId: cluster.id }],
  checkedAt: new Date().toISOString(),
}

const overview: InfrastructureOverview = {
  monitoring,
  koala: {
    state: 'ok', reasons: [], numbers: { requestsPerSecond: 2.5, requestErrorShare: 0.01, requestSeconds: 0.25, modelCallsPerMinute: 3, modelErrorShare: 0, modelSeconds: 12, modelQueued: 2, workflowsStartedHour: 5, activityFailuresHour: 0, workFailuresDay: 1 },
    services: ['koala-backend', 'koala-worker-engine'], lines: ['Koala is healthy.', '2 processes report: koala-backend, koala-worker-engine.'], telemetry: { collector: true, tempo: true }, checkedAt: new Date().toISOString(),
  },
  workloads: [{ namespace: 'searxng', kind: 'Deployment', name: 'searxng', group: 'other', about: { kind: 'other' }, pods: { total: 1, ready: 0 }, state: 'down', reasons: ['it keeps crashing'], restarts: 12, clusterId: cluster.id, clusterName: cluster.name }],
  unreadClusters: [{ clusterId: 'machine-desk', clusterName: 'desk', problem: 'it does not answer (connection refused)' }],
  waiting: [{ workflowId: 'release-p1', kind: 'release', title: 'Releasing Books: abc12345 waits for you on its card', since: 'then', opens: { kind: 'project', id: 'p1' }, cancel: { via: 'run' }, waitsFor: ['decide'] }],
  running: 3,
  failures: [
    { id: 'run:r1', workflowId: 'r1', kind: 'tree', title: 'Tree run: Shop', opens: { kind: 'tree', id: 't1' }, reason: 'the executor could not start its sandbox', failedAt: new Date(Date.now() - 3_600_000).toISOString() },
    { id: 'run:r2', workflowId: 'r2', kind: 'memory-keeper', title: 'The memory keeper, reading Labels', opens: { kind: 'temporal', id: 'r2' }, reason: 'the model did not answer', failedAt: new Date(Date.now() - 7_200_000).toISOString() },
  ],
  dependencies: [],
  signals: [],
  boundToWithdrawn: [],
}

const contents: ClusterContents = {
  clusterId: cluster.id, readAt: 'now', reachable: true, can: ['see-everything'] as 'see-everything'[], finishedJobs: 3, measured: true,
  workloads: [
    { namespace: 'shop', kind: 'Deployment', name: 'shop-odoo', group: 'apps', about: { kind: 'app', id: 'shop', name: 'Shop', mine: true }, pods: { total: 1, ready: 1 }, state: 'ok', reasons: [], restarts: 0, memoryBytes: 512 * 1024 ** 2, cpuCores: 0.12 },
    { namespace: 'koala-run-tree-t1', kind: 'Pod', name: 'workspace', group: 'koala', about: { kind: 'tree', id: 't1', mine: true }, pods: { total: 1, ready: 1 }, state: 'ok', reasons: [], restarts: 0 },
    { namespace: 'odoo-browser-failure', kind: 'StatefulSet', name: 'pg', group: 'koala', about: { kind: 'project', id: 'p9', mine: false, check: true }, pods: { total: 1, ready: 1 }, state: 'ok', reasons: [], restarts: 0 },
    { namespace: 'monitoring', kind: 'StatefulSet', name: 'prometheus', group: 'platform', about: { kind: 'platform' }, release: 'kube-prometheus-stack', pods: { total: 1, ready: 1 }, state: 'ok', reasons: [], restarts: 0 },
    { namespace: 'searxng', kind: 'Deployment', name: 'searxng', group: 'other', about: { kind: 'other' }, pods: { total: 1, ready: 0 }, state: 'down', reasons: ['it keeps crashing'], restarts: 12 },
  ],
  services: [
    { key: 'grafana', label: 'Grafana', does: 'dashboards over the same measurements', installed: true, release: { name: 'kube-prometheus-stack', chart: 'kube-prometheus-stack-79.0.0', version: 'v0.86.0', status: 'deployed' }, state: 'ok', reasons: [], pods: { total: 1, ready: 1 }, dashboard: true, access: 'Opens signed in as admin.' },
    { key: 'gitea', label: 'Gitea', does: 'keeps every project\'s repository and builds', installed: false, state: 'absent', reasons: [], pods: { total: 0, ready: 0 }, dashboard: false, access: 'Opens signed in as provisioning-bot.' },
  ],
  releases: [{ name: 'kube-prometheus-stack', namespace: 'monitoring', status: 'deployed', chart: 'kube-prometheus-stack-79.0.0' }, { name: 'loki', namespace: 'monitoring', status: 'failed', chart: 'loki-6.0.0' }],
  nodes: [{ name: 'lunorica', ready: true, roles: ['control-plane'], version: 'v1.33.1+k3s1', cpuCores: 16, memoryBytes: 64 * 1024 ** 3, gpus: 2 }],
}

const rules: AlertRule[] =[{ id: 'r1', deploymentId: 'books', clusterId: cluster.id, appName: 'Books', summary: 'Books: Books has not answered for 5 minutes', spec: { kind: 'down', threshold: 0, forMinutes: 5 }, createdAt: 'then' }]

describe('what Koala watches and what it told the person, under Settings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(monitoringApi.getAlerts).mockResolvedValue({ firing: monitoring.firing, episodes: [], rules })
  })

  it('lists the alerts set and their history, each under its own heading', async () => {
    shown(<AlertsWatched />)
    expect(await screen.findByRole('list', { name: 'Alerts set' })).toHaveTextContent('Books has not answered for 5 minutes')
    expect(screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)).toEqual(['Alerts set', 'Alert history'])
  })

  it('says it could not read the alerts rather than reading them for ever, and shows them once Try again reads them', async () => {
    vi.mocked(monitoringApi.getAlerts).mockRejectedValueOnce(new Error('Request failed with status code 500'))
    shown(<AlertsWatched />)
    const notice = await screen.findByRole('alert')
    expect(notice).toHaveTextContent('Koala could not read its alerts: Request failed with status code 500')
    fireEvent.click(within(notice).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(screen.queryByText(/Koala could not read its alerts/)).toBeNull())
  })

  it('says why an alert could not be removed, and keeps it listed', async () => {
    vi.mocked(monitoringApi.removeAlertRule).mockRejectedValueOnce(refused('the alert could not be removed from machine-koala: the cluster is stopped'))
    shown(<AlertsWatched />)
    fireEvent.click(await screen.findByRole('button', { name: /Remove/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove it' }))
    const rules = screen.getByRole('list', { name: 'Alerts set' })
    expect(await within(rules).findByText('the alert could not be removed from machine-koala: the cluster is stopped')).toBeInTheDocument()
    expect(rules).toHaveTextContent('Books has not answered for 5 minutes')
  })
})

describe('everything on a machine\'s cluster, the Details of its page', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useShellStore.setState({ confirmDestroy: null, user: null })
    vi.mocked(infrastructureApi.getInfrastructure).mockResolvedValue(overview)
    vi.mocked(infrastructureApi.getClusterContents).mockResolvedValue(contents)
    vi.mocked(monitoringApi.getClusterHealth).mockResolvedValue({ cluster, lines: ['machine-koala needs attention: the disk is 95% full.'], range: '24h', series: [{ chart: 'diskShare', points: [[1, 0.95]] }], firing: [], episodes: [], apps: monitoring.apps })
  })

  it('shows everything on a cluster: workloads by whose they are, platform services, nodes, GPUs and Helm releases', async () => {
    useShellStore.setState({ user: { id: 'op', email: 'op@example.com', permissions: { administer: true } } as never })
    showCluster()
    const apps = await screen.findByTestId('workload-group-apps')
    expect(within(apps).getByRole('link', { name: 'Shop' })).toHaveAttribute('href', '#/apps/shop')
    expect(within(apps).getByText('512 MB')).toBeInTheDocument()
    const koala = screen.getByTestId('workload-group-koala')
    expect(within(koala).getByRole('link', { name: 'its tree' })).toHaveAttribute('href', '#/projects/t1')
    expect(koala).toHaveTextContent('left by a check, its project')
    const platform = screen.getByTestId('workload-group-platform')
    expect(within(platform).queryByTestId('workload-row')).toBeNull()
    fireEvent.click(within(platform).getByRole('button'))
    expect(within(platform).getByText('prometheus')).toBeInTheDocument()
    const other = screen.getByTestId('workload-group-other')
    expect(within(other).getByText('it keeps crashing')).toBeInTheDocument()
    expect(screen.getByText(/3 finished jobs not shown/)).toBeInTheDocument()

    const services = screen.getAllByTestId('platform-service')
    expect(within(services[0]!).getByRole('link', { name: /Open dashboard/ })).toHaveAttribute('href', expect.stringContaining('/clusters/machine-koala/proxy/grafana/'))
    expect(services[1]).toHaveTextContent('Not installed')
    expect(services[0]).toHaveTextContent('Opens signed in as admin.')
    expect(screen.getByTestId('node-row')).toHaveTextContent('Readylunorica')
    expect(screen.getByTestId('node-row')).toHaveTextContent('16 CPU · 64 GB · 2 GPU')
    expect(screen.getByTestId('gpu-panel')).toHaveTextContent('1 of 2 free')
    expect(screen.getByText('loki is failed')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show all 2' }))
    expect(within(screen.getByTestId('helm-releases')).getAllByRole('listitem').map((release) => release.textContent)).toEqual(['kube-prometheus-stack kube-prometheus-stack-79.0.0deployed', 'loki loki-6.0.0failed'])
    fireEvent.click(screen.getByRole('button', { name: 'Hide' }))
    expect(screen.queryByTestId('helm-releases')).toBeNull()
    expect(screen.queryByRole('link', { name: '← Clusters' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'machine-koala' })).toBeNull()
  })

  it('says why a cluster\'s nodes or Helm releases could not be read, rather than showing none', async () => {
    useShellStore.setState({ user: { id: 'op', email: 'op@example.com', permissions: { administer: true } } as never })
    const { nodes: _nodes, releases: _releases, ...rest } = contents
    vi.mocked(infrastructureApi.getClusterContents).mockResolvedValue({ ...rest, nodesProblem: 'the nodes could not be listed: nodes is forbidden', releasesProblem: 'Helm could not list the releases: Kubernetes cluster unreachable' })
    showCluster()
    expect(await screen.findByTestId('nodes-problem')).toHaveTextContent('the nodes could not be listed: nodes is forbidden')
    expect(screen.getByTestId('releases-problem')).toHaveTextContent('Helm could not list the releases: Kubernetes cluster unreachable')
    expect(screen.queryByTestId('node-row')).toBeNull()
  })

  it('shows someone else\'s view of a cluster without its services, nodes, GPUs or releases', async () => {
    const { services: _services, nodes: _nodes, releases: _releases, ...theirs } = contents
    vi.mocked(infrastructureApi.getClusterContents).mockResolvedValue({ ...theirs, can: [] as 'see-everything'[], workloads: contents.workloads.slice(0, 1) })
    showCluster()
    expect(await screen.findByTestId('workload-group-apps')).toBeInTheDocument()
    expect(screen.queryByTestId('platform-service')).toBeNull()
    expect(screen.queryByTestId('node-row')).toBeNull()
    expect(screen.queryByTestId('gpu-panel')).toBeNull()
  })

  it('lets whoever owns a cluster change how long it keeps history, and nobody else', async () => {
    const { unmount } = showCluster()
    const days = await screen.findByRole('spinbutton', { name: 'Days of history' })
    fireEvent.change(days, { target: { value: '30' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(monitoringApi.setHistoryDays).toHaveBeenCalledWith(cluster.id, 30))
    unmount()

    vi.mocked(monitoringApi.getClusterHealth).mockResolvedValue({ cluster: { ...cluster, history: { ...cluster.history, can: [] as 'change'[] } }, lines: [], range: '24h', series: [], firing: [], episodes: [], apps: [] })
    showCluster()
    expect(await screen.findByText('Only whoever owns this cluster can change it.')).toBeInTheDocument()
    expect(screen.queryByRole('spinbutton')).toBeNull()
  })

  it('offers Grafana only to whoever owns the cluster, on the cluster', async () => {
    const notOwned = { ...cluster.history, can: [] as 'change'[] }
    vi.mocked(monitoringApi.getClusterHealth).mockResolvedValue({ cluster: { ...cluster, history: notOwned }, lines: [], range: '24h', series: [], firing: [], episodes: [], apps: [] })
    showCluster()
    expect(await screen.findByText('Only whoever owns this cluster can change it.')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Open in Grafana/ })).toBeNull()
  })

  it('offers the logs of a cluster that is not the one Koala runs in, and leaves removing it to its machine\'s page', async () => {
    const edge: ClusterRow = { ...cluster, id: 'c2', name: 'edge', own: false }
    vi.mocked(infrastructureApi.getInfrastructure).mockResolvedValue({ ...overview, monitoring: { ...monitoring, clusters: [cluster, edge] } })
    const { unmount } = showCluster('c2')
    fireEvent.click(await screen.findByRole('button', { name: /Logs/ }))
    expect(shell.openClusterLogs).toHaveBeenCalledWith('c2')
    expect(screen.queryByRole('link', { name: /Goes when its machine is removed/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Destroy|Abort|Remove machine/ })).toBeNull()
    unmount()
    showCluster()
    await screen.findByTestId('workload-group-apps')
    expect(screen.queryByRole('button', { name: /Logs/ })).toBeNull()
  })

  it('says why what is on a cluster could not be read, rather than showing it empty, and shows it once Try again reads it', async () => {
    vi.mocked(infrastructureApi.getClusterContents).mockRejectedValueOnce(refused('machine-koala is stopped until something runs on it'))
    showCluster()
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.queryByTestId('workload-group-apps')).toBeNull()
    await saysItCouldNotRead('cluster contents', 'machine-koala is stopped until something runs on it', () => screen.findByTestId('workload-group-apps'))
  })

  it('says why a cluster\'s monitoring could not be read, and shows it once Try again reads it', async () => {
    vi.mocked(monitoringApi.getClusterHealth).mockRejectedValueOnce(refused('Prometheus on machine-koala is not answering since 09:00: its pod is not ready'))
    showCluster()
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.queryByTestId('cluster-health')).toBeNull()
    await saysItCouldNotRead('monitoring', 'Prometheus on machine-koala is not answering since 09:00: its pod is not ready', () => screen.findByTestId('cluster-health'))
  })

  it('says it could not read the clusters on a cluster\'s page rather than leaving out its logs, and offers them once Try again reads them', async () => {
    const edge: ClusterRow = { ...cluster, id: 'c2', name: 'edge', own: false }
    vi.mocked(infrastructureApi.getInfrastructure).mockRejectedValueOnce(new Error('Request failed with status code 502')).mockResolvedValue({ ...overview, monitoring: { ...monitoring, clusters: [cluster, edge] } })
    showCluster('c2')
    await screen.findByTestId('cluster-health')
    await saysItCouldNotRead('clusters and what runs', 'Request failed with status code 502', () => screen.findByRole('button', { name: /Logs/ }))
  })

  it('says why a new length of history was not kept', async () => {
    vi.mocked(monitoringApi.setHistoryDays).mockRejectedValueOnce(refused('Prometheus could not be reconfigured: the cluster is stopped'))
    showCluster()
    fireEvent.change(await screen.findByRole('spinbutton', { name: 'Days of history' }), { target: { value: '30' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Prometheus could not be reconfigured: the cluster is stopped')).toBeInTheDocument()
  })
})
