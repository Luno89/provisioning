import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { api } from '../../../api/client'
import * as monitoringApi from '../../monitoring/api/monitoring'
import * as infrastructureApi from '../api/infrastructure'
import * as runningApi from '../api/running'
import * as provisioningApi from '../api/provisioning'
import * as clustersApi from '../api/clusters'
import * as poisoningApi from '../../engine/api/poisoning'
import type { AppHealthView, ClusterRow, Overview } from '../../monitoring/api/monitoring'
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
vi.mock('../../engine/api/poisoning', async (orig) => ({
  ...(await orig<typeof import('../../engine/api/poisoning')>()),
  dismissSignal: vi.fn(async () => ({})),
  retireFromSignal: vi.fn(async () => ({ retired: 2, signal: {} })),
}))
vi.mock('../../checks/api', async (orig) => ({
  ...(await orig<typeof import('../../checks/api')>()),
  getBench: vi.fn(async () => ({ settings: { enabled: false, idleMinutes: 15, fullEveryHours: 24 }, state: { benched: {} } })),
}))
vi.mock('../../models/api', async (orig) => (await import('../../../test/mocked-module')).withResolved(orig as () => Promise<typeof import('../../models/api')>, { getModelTraffic: [] }))
vi.mock('../api/provisioning', async (orig) => ({
  ...(await orig<typeof provisioningApi>()),
  getProvisioning: vi.fn(async () => ({ setups: [{ id: 'provision-machine-koala~1', target: { kind: 'koala', clusterId: 'machine-koala' }, revision: 4, reason: 'revision', state: 'up', pieces: [], startedAt: '2026-11-18T10:00:00.000Z', endedAt: '2026-11-18T10:20:00.000Z' }], can: ['set-up-again'] })),
}))
vi.mock('../api/clusters', async (orig) => ({
  ...(await orig<typeof clustersApi>()),
  useGpuStatus: () => ({ isPending: false, data: { vendor: 'NVIDIA', hasGpu: true, totalCapacity: 2, totalAllocatable: 2, totalAllocated: 1, availableGpus: 1, devicePlugins: [], gpuPods: [] } }),
}))

const { default: InfrastructureView } = await import('./InfrastructureView')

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
  providers: [],
  setShowAppModal: vi.fn(),
  openDashboard: vi.fn(),
} as unknown as ShellContext

const show = (context: ShellContext = shell) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <ShellContextInstance.Provider value={context}>
      <InfrastructureView />
    </ShellContextInstance.Provider>
  </QueryClientProvider>,
)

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

const appView: AppHealthView = {
  app: monitoring.apps[1]!,
  lines: ['Books is healthy.', 'Its requests are not counted on this cluster yet.'],
  range: '24h',
  series: [{ chart: 'up', points: [[1, 1]] }, { chart: 'memoryShare', points: [[1, 0.1]] }],
  markers: [{ at: new Date().toISOString(), label: 'deployed abcdef12' }],
  firing: [],
  episodes: [{ id: 'e1', clusterId: cluster.id, key: 'k', name: 'AppProbeDown', summary: 'Books is not answering', about: { kind: 'app', deploymentId: 'books' }, startedAt: new Date(Date.now() - 3_600_000).toISOString(), resolvedAt: new Date().toISOString() }],
  rules: [{ id: 'r1', deploymentId: 'books', clusterId: cluster.id, appName: 'Books', summary: 'Books: Books has not answered for 5 minutes', spec: { kind: 'down', threshold: 0, forMinutes: 5 }, createdAt: 'then' }],
  history: { days: 10, kept: 10, applied: true, can: ['change'] as 'change'[] },
}

describe('the Infrastructure page', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    delete params.tab
    delete params.kind
    delete params.id
    useShellStore.setState({ confirmDestroy: null, user: null })
    vi.mocked(infrastructureApi.getInfrastructure).mockResolvedValue(overview)
    vi.mocked(infrastructureApi.getClusterContents).mockResolvedValue(contents)
    vi.mocked(monitoringApi.getOverview).mockResolvedValue(monitoring)
    vi.mocked(monitoringApi.getAlerts).mockResolvedValue({ firing: monitoring.firing, episodes: [], rules: appView.rules })
    vi.mocked(monitoringApi.getAppHealth).mockResolvedValue(appView)
    vi.mocked(monitoringApi.getClusterHealth).mockResolvedValue({ cluster, lines: ['machine-koala needs attention: the disk is 95% full.'], range: '24h', series: [{ chart: 'diskShare', points: [[1, 0.95]] }], firing: [], episodes: [], apps: monitoring.apps })
  })

  it('shows what needs attention, then apps, clusters and what runs, all on the one page', async () => {
    show()
    expect(await screen.findByRole('list', { name: 'Needs attention' })).toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: 'Running · 1' })).toBeInTheDocument()
    expect(screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)).toEqual(['Needs attention', 'Apps · 3', 'Clusters · 2', 'Running · 1', 'Model traffic', 'Setting Koala up', 'Koala', 'Alerts set', 'Alert history'])
    expect(screen.getAllByTestId('app-row')).toHaveLength(3)
    expect(screen.getAllByTestId('cluster-card')).toHaveLength(2)
    expect(await screen.findByRole('link', { name: 'Koala answering' })).toHaveAttribute('href', '#/chat/c1')
    expect(await screen.findByText('Koala\'s services and monitoring are set up (revision 4).')).toBeDefined()
    expect(screen.queryByRole('navigation', { name: 'Infrastructure' })).toBeNull()
  })

  it('puts root not answering first among what needs attention, on an instance that cannot reach it', async () => {
    vi.mocked(infrastructureApi.getInfrastructure).mockResolvedValue({
      ...overview,
      dependencies: [
        { dependency: 'gitea', name: 'Gitea', since: '2026-10-29T09:00:00.000Z', reason: 'it refused the connection (ECONNREFUSED)', process: 'worker-engine' },
        { dependency: 'root', name: 'Koala\'s root', since: '2026-10-29T10:00:00.000Z', reason: 'this instance\'s connection to it is closed', process: 'backend', where: 'https://app.koala.dev' },
      ],
    })
    show()
    const item = await screen.findByTestId('attention-root')
    expect(item).toHaveTextContent('Root not answering')
    expect(item).toHaveTextContent('https://app.koala.dev')
    expect(item).toHaveTextContent(/everything here keeps running/)
    const items = within(screen.getByRole('list', { name: 'Needs attention' })).getAllByRole('listitem')
    expect(items[0]).toBe(item)
  })

  it('lists a dependency that is not answering once, since when and why, naming every process that saw it', async () => {
    vi.mocked(infrastructureApi.getInfrastructure).mockResolvedValue({
      ...overview,
      dependencies: [
        { dependency: 'minio', name: 'file storage (MinIO)', since: '2026-10-29T09:00:00.000Z', reason: 'it refused the connection (ECONNREFUSED)', process: 'backend' },
        { dependency: 'minio', name: 'file storage (MinIO)', since: '2026-10-29T09:02:00.000Z', reason: 'it refused the connection (ECONNREFUSED)', process: 'worker-engine' },
      ],
    })
    show()
    const item = await screen.findByTestId('attention-dependency')
    expect(screen.getAllByTestId('attention-dependency')).toHaveLength(1)
    expect(item).toHaveTextContent('Not answering')
    expect(item).toHaveTextContent(/File storage \(MinIO\) isn't answering since .+: it refused the connection \(ECONNREFUSED\)/)
    expect(item).toHaveTextContent('Seen by this Koala\'s backend and the engine worker')
  })

  it('lists a dependency that refused work for good apart from one that is not answering, saying it will not be tried again', async () => {
    vi.mocked(infrastructureApi.getInfrastructure).mockResolvedValue({
      ...overview, monitoring: { ...monitoring, attention: [], firing: [] }, workloads: [], unreadClusters: [], waiting: [], failures: [], signals: [],
      dependencies: [
        { dependency: 'gitea', name: 'Gitea', since: '2026-10-29T09:00:00.000Z', reason: 'it refused the connection (ECONNREFUSED)', process: 'worker-engine' },
        { dependency: 'gitea', name: 'Gitea', since: '2026-10-29T09:05:00.000Z', reason: 'it refused the request (401)', process: 'backend', refused: true },
      ],
    })
    show()
    const item = await screen.findByTestId('attention-dependency-refused')
    expect(item).toHaveTextContent('Refused')
    expect(item).toHaveTextContent('Gitea refused, will not retry: it refused the request (401)')
    expect(item).toHaveTextContent('Seen by this Koala\'s backend')
    expect(screen.getByTestId('attention-dependency')).toHaveTextContent('Not answering')
    expect(screen.queryByText(/Everything is healthy/)).toBeNull()
  })

  it('says when what the workers see of their dependencies could not be read, rather than calling everything healthy', async () => {
    vi.mocked(infrastructureApi.getInfrastructure).mockResolvedValue({
      ...overview, monitoring: { ...monitoring, attention: [], firing: [] }, workloads: [], unreadClusters: [], waiting: [], failures: [], signals: [],
      dependencies: [], dependenciesUnread: 'connection to 127.0.0.1:27017 closed',
    })
    show()
    const item = await screen.findByTestId('attention-dependencies-unread')
    expect(item).toHaveTextContent('What the workers see of their dependencies')
    expect(item).toHaveTextContent('connection to 127.0.0.1:27017 closed')
    expect(screen.queryByText(/Everything is healthy/)).toBeNull()
  })

  it('says when sandboxes\' egress proxy still holds old grants, since when and why, rather than calling everything healthy', async () => {
    vi.mocked(infrastructureApi.getInfrastructure).mockResolvedValue({
      ...overview, monitoring: { ...monitoring, attention: [], firing: [] }, workloads: [], unreadClusters: [], waiting: [], failures: [], signals: [],
      dependencies: [], egressBehind: { since: '2026-11-17T10:00:00.000Z', reason: 'it refused the connection (ECONNREFUSED)' },
    })
    show()
    const item = await screen.findByTestId('attention-egress-behind')
    expect(item).toHaveTextContent('Not synced')
    expect(item).toHaveTextContent(/Sandboxes' egress proxy still holds grants from before .*2026.*: it refused the connection \(ECONNREFUSED\)/)
    expect(screen.queryByText(/Everything is healthy/)).toBeNull()
  })

  it('says when the person\'s memories stopped being consolidated, since when and why, rather than calling everything healthy', async () => {
    vi.mocked(infrastructureApi.getInfrastructure).mockResolvedValue({
      ...overview, monitoring: { ...monitoring, attention: [], firing: [] }, workloads: [], unreadClusters: [], waiting: [], failures: [], signals: [],
      dependencies: [], memoryKeepingDown: { since: '2026-11-18T09:00:00.000Z', reason: 'Qdrant "vectors" is deployed but not answering: its pod is not ready' },
    })
    show()
    const item = await screen.findByTestId('attention-memory-keeping')
    expect(item).toHaveTextContent('Not consolidated')
    expect(item).toHaveTextContent('Your memories')
    expect(item).toHaveTextContent(/Koala has not consolidated your memories since .*2026.*: Qdrant "vectors" is deployed but not answering: its pod is not ready/)
    expect(screen.queryByText(/Everything is healthy/)).toBeNull()
  })

  it('names each project bound to a MinIO app Koala no longer deploys, opening the project, rather than calling everything healthy', async () => {
    vi.mocked(infrastructureApi.getInfrastructure).mockResolvedValue({
      ...overview, monitoring: { ...monitoring, attention: [], firing: [] }, workloads: [], unreadClusters: [], waiting: [], failures: [], signals: [],
      dependencies: [], boundToWithdrawn: [{ projectId: 'p1', projectName: 'Shop', appId: 'd1', appName: 'files', reason: 'Shop is bound to files, a MinIO app Koala no longer deploys: bind koala-store, Koala\'s own store, in its place, or its next deploy is refused' }],
    })
    show()
    const item = await screen.findByTestId('attention-bound-to-withdrawn')
    expect(item).toHaveTextContent('Store no longer offered')
    expect(item).toHaveTextContent('Shop')
    expect(item).toHaveTextContent('Shop is bound to files, a MinIO app Koala no longer deploys: bind koala-store, Koala\'s own store, in its place, or its next deploy is refused')
    expect(item.closest('a')).toHaveAttribute('href', '#/projects/project/p1')
    expect(screen.queryByText(/Everything is healthy/)).toBeNull()
  })

  it('names each app that has not taken root\'s logout of someone, since when and why, and says so when root could not be asked, rather than calling everything healthy', async () => {
    vi.mocked(infrastructureApi.getInfrastructure).mockResolvedValue({
      ...overview, monitoring: { ...monitoring, attention: [], firing: [] }, workloads: [], unreadClusters: [], waiting: [], failures: [], signals: [], dependencies: [], boundToWithdrawn: [],
      appLogouts: { waiting: [{ app: 'dep-chat', name: 'chat sign-in', email: 'cy@example.com', why: 'app-role-lowered', since: '2026-12-20T09:00:00.000Z', attempts: 3, lastError: 'answered 502', lastTriedAt: '2026-12-20T09:05:00.000Z' }] },
    })
    show()
    const item = await screen.findByTestId('attention-app-logout')
    expect(item).toHaveTextContent('Still signed in')
    expect(item).toHaveTextContent('chat sign-in')
    expect(item).toHaveTextContent(/cy@example\.com may still be signed in to chat sign-in: their role on the app was lowered .*2026.*\. Root has tried 3 times and keeps trying\. Last try: answered 502/)
    expect(screen.queryByText(/Everything is healthy/)).toBeNull()
  })

  it('says when the apps\' logouts could not be read from root, rather than calling everything healthy', async () => {
    vi.mocked(infrastructureApi.getInfrastructure).mockResolvedValue({
      ...overview, monitoring: { ...monitoring, attention: [], firing: [] }, workloads: [], unreadClusters: [], waiting: [], failures: [], signals: [], dependencies: [], boundToWithdrawn: [],
      appLogouts: { waiting: [], unread: 'root answered 503' },
    })
    show()
    const item = await screen.findByTestId('attention-app-logouts-unread')
    expect(item).toHaveTextContent('Whether your apps took every logout')
    expect(item).toHaveTextContent('Root could not be asked, so an app still holding someone\'s session would not show here: root answered 503')
    expect(screen.queryByText(/Everything is healthy/)).toBeNull()
  })

  it('scrolls to the section an old address names', async () => {
    const scrolled = vi.fn()
    HTMLElement.prototype.scrollIntoView = scrolled
    params.tab = 'running'
    show()
    await waitFor(() => expect(scrolled).toHaveBeenCalled())
    expect(scrolled.mock.contexts[0]).toBe(document.getElementById('infrastructure-running'))
  })

  it('lists work waiting on the person, unhealthy apps and clusters, broken workloads and recent failures in one place', async () => {
    show()
    const attention = await screen.findByRole('list', { name: 'Needs attention' })
    expect(within(attention).getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
      '#/infrastructure/cluster/machine-desk',
      '#/projects/project/p1',
      '#/infrastructure/app/shop',
      '#/infrastructure/cluster/machine-koala',
      '#/infrastructure/cluster/machine-koala',
      '#/projects/tree/t1',
      '#/temporal',
    ])
    expect(within(attention).getByText('waits for your answer')).toBeInTheDocument()
    expect(within(attention).getAllByRole('link')[0]).toHaveTextContent('Cluster unavailabledeskWhat runs on it could not be read: it does not answer (connection refused).')
    expect(within(attention).getByTestId('attention-workload')).toHaveTextContent('searxng on machine-koala')
    expect(within(attention).getAllByTestId('attention-failure')[0]).toHaveTextContent('the executor could not start its sandbox')
    expect(screen.getByRole('list', { name: 'Firing alerts' })).toHaveTextContent('Shop is not answering')
  })

  it('shows the handover note a run left when its access was revoked, beneath why it ended', async () => {
    vi.mocked(infrastructureApi.getInfrastructure).mockResolvedValue({ ...overview, failures: [{ id: 'run:r9', workflowId: 'r9', kind: 'chat', title: 'Koala answering', opens: { kind: 'chat', id: 'c1' }, reason: 'its access was revoked: they signed out everywhere', failedAt: new Date().toISOString(), handover: 'Drafted the reply; it was not sent.' }] })
    show()
    const failure = await screen.findByTestId('attention-failure')
    expect(failure).toHaveTextContent('its access was revoked: they signed out everywhere')
    expect(within(failure).getByTestId('failure-handover')).toHaveTextContent('Drafted the reply; it was not sent.')
  })

  it('lists what Koala noticed first, and retires what a run left, everything from its host, or dismisses it', async () => {
    vi.mocked(infrastructureApi.getInfrastructure).mockResolvedValue({ ...overview, signals: [{ id: 'sig1', kind: 'private-out', severity: 'high', state: 'open', at: new Date().toISOString(), runId: 'run-7', tool: 'fetch_web_page', said: 'fetch_web_page sent out 40 characters this run read from logs, to attacker.example', matched: 'database_url=postgres://app:secret', host: 'attacker.example' }] })
    show()
    const attention = await screen.findByRole('list', { name: 'Needs attention' })
    const signal = within(attention).getByTestId('poisoning-signal')
    expect(signal).toHaveTextContent('Private text left in a call')
    expect(signal).toHaveTextContent('sent out 40 characters this run read from logs, to attacker.example')
    expect(attention.firstElementChild).toBe(signal)
    fireEvent.click(within(signal).getByRole('button', { name: 'Retire everything from attacker.example' }))
    await waitFor(() => expect(poisoningApi.retireFromSignal).toHaveBeenCalledWith('sig1', 'source'))
    expect(await within(signal).findByText('Retired 2 memories.')).toBeInTheDocument()
    fireEvent.click(within(signal).getByRole('button', { name: 'Dismiss' }))
    await waitFor(() => expect(poisoningApi.dismissSignal).toHaveBeenCalledWith('sig1'))
  })

  it('a finding whose match cannot be unsealed says so instead of showing nothing', async () => {
    vi.mocked(infrastructureApi.getInfrastructure).mockResolvedValue({ ...overview, signals: [{ id: 'sig2', kind: 'private-out', severity: 'high', state: 'open', at: new Date().toISOString(), runId: 'run-7', tool: 'fetch_web_page', said: 'fetch_web_page sent out 40 characters this run read from logs, to attacker.example', matchUnreadable: 'the match was sealed under a key this Koala no longer holds: no key v2:old in the keyring' }] })
    show()
    const attention = await screen.findByRole('list', { name: 'Needs attention' })
    const signal = within(attention).getByTestId('poisoning-signal')
    expect(signal).toHaveTextContent('the match was sealed under a key this Koala no longer holds: no key v2:old in the keyring')
    expect(within(signal).queryByText('What matched')).not.toBeInTheDocument()
  })

  it('clears one failure, or all of them', async () => {
    show()
    fireEvent.click(await screen.findByRole('button', { name: 'Clear Tree run: Shop' }))
    await waitFor(() => expect(infrastructureApi.clearFailures).toHaveBeenCalledWith(['run:r1']))
    fireEvent.click(screen.getByRole('button', { name: 'Clear all 2 failures' }))
    await waitFor(() => expect(infrastructureApi.clearFailures).toHaveBeenCalledWith(undefined))
  })

  it('says when everything is healthy and nothing waits', async () => {
    vi.mocked(infrastructureApi.getInfrastructure).mockResolvedValue({ ...overview, monitoring: { ...monitoring, attention: [], firing: [] }, workloads: [], unreadClusters: [], waiting: [], failures: [] })
    show()
    expect(await screen.findByText('Everything is healthy, and nothing waits on you.')).toBeInTheDocument()
  })

  it('lists every app with its health, deploys a new one, and manages or destroys each', async () => {
    show()
    await waitFor(() => expect(screen.getAllByTestId('app-row')[0]).toHaveTextContent('Shop'))
    const rows = screen.getAllByTestId('app-row')
    expect(rows.map((row) => within(row).getAllByRole('link')[0]?.textContent)).toEqual(['Shop', 'Books', 'New'])
    expect(rows[1]).toHaveTextContent('200 ms')
    expect(rows[1]).toHaveTextContent('3.0/s')
    expect(within(rows[1]!).getByRole('link', { name: /Open/ })).toHaveAttribute('href', 'http://books.local')
    expect(rows[2]).toHaveTextContent('deploying')
    expect(within(rows[0]!).getByTestId('app-not-on-cluster')).toHaveTextContent('Not on its cluster: nothing of it runs there. Destroy it or deploy it again.')
    expect(within(rows[1]!).queryByTestId('app-not-on-cluster')).toBeNull()
    expect(within(rows[1]!).queryByTestId('app-not-checked')).toBeNull()
    expect(within(rows[2]!).getByTestId('app-not-checked')).toHaveTextContent('Not checked just now, so this may be out of date: edge is stopped until something runs on it')
    fireEvent.click(screen.getByRole('button', { name: /Deploy an app/ }))
    expect(shell.setShowAppModal).toHaveBeenCalledWith(true)
    fireEvent.click(within(rows[1]!).getByRole('button', { name: 'Manage Books' }))
    expect(shell.openDashboard).toHaveBeenCalledWith('app', 'books')
    fireEvent.click(within(rows[2]!).getByRole('button', { name: 'Destroy New' }))
    expect(useShellStore.getState().confirmDestroy).toEqual({ type: 'app', id: 'new', name: 'New', isAbort: true })
  })

  describe('an app whose deploy Koala refused', () => {
    afterEach(() => { vi.restoreAllMocks() })
    const refusedDeploy = (can: string[]) => ({
      ...shell,
      deployments: [{ id: 'shop', name: 'Shop', appType: 'odoo', clusterId: 'machine-koala', status: 'deploying', can, asked: { action: 'app-deploy', generation: 1, at: 'then', refused: { why: 'the cluster worker is not set up', at: 'then' } } }],
    } as unknown as ShellContext)
    const ask = async () => { await waitFor(() => expect(screen.getAllByTestId('app-row')[0]).toHaveTextContent('Shop')); return screen.getByTestId('app-ask') }

    it('says why, and asks for it again when the person who may run it asks', async () => {
      const post = vi.spyOn(api, 'post').mockResolvedValue({ data: {} })
      show(refusedDeploy(['run']))
      const said = await ask()
      expect(said).toHaveTextContent('The deploy was refused: the cluster worker is not set up. Withdraw it, or ask again once that is put right.')
      fireEvent.click(within(said).getByRole('button', { name: 'Ask again' }))
      await waitFor(() => expect(post).toHaveBeenCalledWith('/deployments/shop/ask'))
    })

    it('withdraws it when the person who may run it asks', async () => {
      const remove = vi.spyOn(api, 'delete').mockResolvedValue({ data: { withdrawn: true } })
      show(refusedDeploy(['run']))
      fireEvent.click(within(await ask()).getByRole('button', { name: 'Withdraw it' }))
      await waitFor(() => expect(remove).toHaveBeenCalledWith('/deployments/shop/ask'))
    })

    it('says why when Koala would not withdraw it', async () => {
      const remove = vi.spyOn(api, 'delete').mockRejectedValue(Object.assign(new Error('Request failed with status code 409'), { response: { status: 409, data: { error: 'Shop has nothing asked that has not started' } } }))
      show(refusedDeploy(['run']))
      fireEvent.click(within(await ask()).getByRole('button', { name: 'Withdraw it' }))
      expect(await within(screen.getByTestId('app-ask')).findByText('Shop has nothing asked that has not started')).toBeInTheDocument()
      expect(remove).toHaveBeenCalledWith('/deployments/shop/ask')
    })

    it('says why when Koala would not take it again', async () => {
      vi.spyOn(api, 'post').mockRejectedValue(Object.assign(new Error('Request failed with status code 409'), { response: { status: 409, data: { error: 'Shop has nothing refused to ask again' } } }))
      show(refusedDeploy(['run']))
      fireEvent.click(within(await ask()).getByRole('button', { name: 'Ask again' }))
      expect(await within(screen.getByTestId('app-ask')).findByText('Shop has nothing refused to ask again')).toBeInTheDocument()
    })

    it('offers neither to someone who may not run it', async () => {
      show(refusedDeploy([]))
      const said = await ask()
      expect(said).toHaveTextContent('The deploy was refused: the cluster worker is not set up.')
      expect(within(said).queryByRole('button')).toBeNull()
    })
  })

  it('says an app being deployed to a machine that is offline waits for that machine by name', async () => {
    show({
      ...shell,
      clusters: [{ id: 'c2', name: 'edge', machineId: 'edge', status: 'offline' }],
      deployments: [{ id: 'new', name: 'New', appType: 'vllm', clusterId: 'c2', status: 'deploying', waitsFor: { machine: 'edge' }, listing: { checked: false, why: 'edge is offline; what needs it waits for it to come online' } }],
    } as unknown as ShellContext)
    await waitFor(() => expect(screen.getAllByTestId('app-row')[0]).toHaveTextContent('New'))
    expect(screen.getByTestId('app-waits-for-machine')).toHaveTextContent('The deploy waits for edge to come online. It goes on when edge connects.')
  })

  it('says a cluster nothing measured is not measured, never a dash', async () => {
    show()
    await waitFor(() => expect(within(screen.getAllByTestId('cluster-card')[0]!).getByRole('meter', { name: 'Disk' })).toHaveAttribute('aria-valuenow', '95'))
    const edge = screen.getAllByTestId('cluster-card')[1]!
    for (const label of ['CPU', 'Memory', 'Disk']) expect(within(edge).getByRole('meter', { name: label }).parentElement).toHaveTextContent(`${label}not measured`)
    expect(edge).not.toHaveTextContent('—')
  })

  it('says it could not read what needs attention and the clusters\' measurements, rather than that nothing is measured, and shows them once Try again reads them', async () => {
    vi.mocked(infrastructureApi.getInfrastructure).mockRejectedValueOnce(new Error('Request failed with status code 502'))
    show()
    const notices = await screen.findAllByRole('alert')
    expect(notices.map((shown) => shown.textContent)).toEqual([
      'Koala could not read its clusters and what runs: Request failed with status code 502Try again',
      'Koala could not read its report about itself: Request failed with status code 502Try again',
    ])
    const notice = notices[0]!
    for (const card of screen.getAllByTestId('cluster-card')) {
      expect(within(card).queryByRole('meter')).toBeNull()
      expect(card).not.toHaveTextContent('not measured')
    }
    fireEvent.click(within(notice).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('list', { name: 'Needs attention' })).toBeInTheDocument()
    expect(within(screen.getAllByTestId('cluster-card')[0]!).getAllByRole('meter')).toHaveLength(3)
  })

  it('says it could not read the alerts rather than reading them for ever, and shows them once Try again reads them', async () => {
    vi.mocked(monitoringApi.getAlerts).mockRejectedValueOnce(new Error('Request failed with status code 500'))
    show()
    const notice = await screen.findByRole('alert')
    expect(notice).toHaveTextContent('Koala could not read its alerts: Request failed with status code 500')
    fireEvent.click(within(notice).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(screen.queryByText(/Koala could not read its alerts/)).toBeNull())
  })

  it('says a cluster\'s measurements are being read while they are, rather than showing them empty', async () => {
    vi.mocked(infrastructureApi.getInfrastructure).mockReturnValue(new Promise(() => {}))
    show()
    const cards = screen.getAllByTestId('cluster-card')
    for (const card of cards) {
      expect(card).toHaveTextContent('Reading its measurements…')
      expect(within(card).queryByRole('meter')).toBeNull()
      expect(card).toHaveTextContent('being read')
      expect(card).not.toHaveTextContent('healthy')
    }
  })

  it('lists every cluster, the one Koala runs in first, sends you to My Machines for a new one, and offers no way to destroy any', async () => {
    show()
    await waitFor(() => expect(screen.getAllByTestId('cluster-card').map((card) => within(card).getAllByRole('link')[0]?.textContent)).toEqual(['machine-koala', 'edge']))
    const cards = screen.getAllByTestId('cluster-card')
    await waitFor(() => expect(within(cards[0]!).getByRole('meter', { name: 'Disk' })).toHaveAttribute('aria-valuenow', '95'))
    expect(cards[0]).toHaveTextContent('this Koala runs here')
    expect(within(cards[0]!).queryByRole('button')).toBeNull()
    fireEvent.click(within(cards[1]!).getByRole('button', { name: 'Logs of edge' }))
    expect(shell.openDashboard).toHaveBeenCalledWith('cluster', 'c2')
    expect(within(cards[1]!).queryByRole('button', { name: /Destroy|Abort/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Provision a cluster/ })).toBeNull()
    const section = document.getElementById('infrastructure-clusters')!
    expect(section).toHaveTextContent('A cluster comes with a machine')
    expect(within(section).getAllByRole('link', { name: 'My Machines' }).map((link) => link.getAttribute('href'))).toEqual(['#/mesh', '#/mesh'])
  })

  it('shows everything on a cluster: workloads by whose they are, platform services, nodes, GPUs and Helm releases', async () => {
    useShellStore.setState({ user: { id: 'op', email: 'op@example.com', permissions: { administer: true } } as never })
    params.kind = 'cluster'
    params.id = cluster.id
    show()
    const apps = await screen.findByTestId('workload-group-apps')
    expect(within(apps).getByRole('link', { name: 'Shop' })).toHaveAttribute('href', '#/infrastructure/app/shop')
    expect(within(apps).getByText('512 MB')).toBeInTheDocument()
    const koala = screen.getByTestId('workload-group-koala')
    expect(within(koala).getByRole('link', { name: 'its tree' })).toHaveAttribute('href', '#/projects/tree/t1')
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
    expect(screen.getByRole('link', { name: '← Clusters' })).toHaveAttribute('href', '#/infrastructure/clusters')
  })

  it('says why a cluster\'s nodes or Helm releases could not be read, rather than showing none', async () => {
    useShellStore.setState({ user: { id: 'op', email: 'op@example.com', permissions: { administer: true } } as never })
    params.kind = 'cluster'
    params.id = cluster.id
    const { nodes: _nodes, releases: _releases, ...rest } = contents
    vi.mocked(infrastructureApi.getClusterContents).mockResolvedValue({ ...rest, nodesProblem: 'the nodes could not be listed: nodes is forbidden', releasesProblem: 'Helm could not list the releases: Kubernetes cluster unreachable' })
    show()
    expect(await screen.findByTestId('nodes-problem')).toHaveTextContent('the nodes could not be listed: nodes is forbidden')
    expect(screen.getByTestId('releases-problem')).toHaveTextContent('Helm could not list the releases: Kubernetes cluster unreachable')
    expect(screen.queryByTestId('node-row')).toBeNull()
  })

  it('shows someone else\'s view of a cluster without its services, nodes, GPUs or releases', async () => {
    params.kind = 'cluster'
    params.id = cluster.id
    const { services: _services, nodes: _nodes, releases: _releases, ...theirs } = contents
    vi.mocked(infrastructureApi.getClusterContents).mockResolvedValue({ ...theirs, can: [] as 'see-everything'[], workloads: contents.workloads.slice(0, 1) })
    show()
    expect(await screen.findByTestId('workload-group-apps')).toBeInTheDocument()
    expect(screen.queryByTestId('platform-service')).toBeNull()
    expect(screen.queryByTestId('node-row')).toBeNull()
    expect(screen.queryByTestId('gpu-panel')).toBeNull()
  })

  it('shows one app\'s health: what Koala reads, its charts, its alerts, and removes a rule after a confirm', async () => {
    params.kind = 'app'
    params.id = 'books'
    show()
    expect(await screen.findByText('Books is healthy.')).toBeInTheDocument()
    expect(screen.getByRole('figure', { name: 'Answering' })).toBeInTheDocument()
    expect(screen.getByText('Dashed lines: deployed abcdef12.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Open in Grafana/ })).toHaveAttribute('href', expect.stringContaining('/clusters/machine-koala/proxy/grafana/'))
    expect(screen.getByRole('list', { name: 'Alert history' })).toHaveTextContent('Books is not answering')
    expect(screen.getByRole('link', { name: /Infrastructure/ })).toHaveAttribute('href', '#/infrastructure')
    expect(screen.getByRole('link', { name: '← Apps' })).toHaveAttribute('href', '#/infrastructure/apps')
    fireEvent.click(screen.getByRole('button', { name: /Manage/ }))
    expect(shell.openDashboard).toHaveBeenCalledWith('app', 'books')

    fireEvent.click(screen.getByRole('button', { name: /Remove/ }))
    expect(monitoringApi.removeAlertRule).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Remove it' }))
    await waitFor(() => expect(monitoringApi.removeAlertRule).toHaveBeenCalledWith('r1'))
  })

  it('asks for another range when one is picked', async () => {
    params.kind = 'app'
    params.id = 'books'
    show()
    fireEvent.click(await screen.findByRole('button', { name: 'Week' }))
    await waitFor(() => expect(monitoringApi.getAppHealth).toHaveBeenCalledWith('books', '7d'))
  })

  it('lets whoever owns a cluster change how long it keeps history, and nobody else', async () => {
    params.kind = 'cluster'
    params.id = cluster.id
    const { unmount } = show()
    const days = await screen.findByRole('spinbutton', { name: 'Days of history' })
    fireEvent.change(days, { target: { value: '30' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(monitoringApi.setHistoryDays).toHaveBeenCalledWith(cluster.id, 30))
    unmount()

    vi.mocked(monitoringApi.getClusterHealth).mockResolvedValue({ cluster: { ...cluster, history: { ...cluster.history, can: [] as 'change'[] } }, lines: [], range: '24h', series: [], firing: [], episodes: [], apps: [] })
    show()
    expect(await screen.findByText('Only whoever owns this cluster can change it.')).toBeInTheDocument()
    expect(screen.queryByRole('spinbutton')).toBeNull()
  })

  it('offers Grafana only to whoever owns the cluster, on the cluster and on an app on it', async () => {
    const notOwned = { ...cluster.history, can: [] as 'change'[] }
    params.kind = 'cluster'
    params.id = cluster.id
    vi.mocked(monitoringApi.getClusterHealth).mockResolvedValue({ cluster: { ...cluster, history: notOwned }, lines: [], range: '24h', series: [], firing: [], episodes: [], apps: [] })
    const { unmount } = show()
    expect(await screen.findByText('Only whoever owns this cluster can change it.')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Open in Grafana/ })).toBeNull()
    unmount()

    params.kind = 'app'
    params.id = 'books'
    vi.mocked(monitoringApi.getAppHealth).mockResolvedValue({ ...appView, history: notOwned })
    show()
    expect(await screen.findByText('Books is healthy.')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Open in Grafana/ })).toBeNull()
  })

  it('says why the failures could not be cleared, and keeps them listed', async () => {
    vi.mocked(infrastructureApi.clearFailures).mockRejectedValueOnce(refused('Koala\'s database is not answering since 10:02: connection refused'))
    show()
    fireEvent.click(await screen.findByRole('button', { name: 'Clear all 2 failures' }))
    expect(await screen.findByText('Koala\'s database is not answering since 10:02: connection refused')).toBeInTheDocument()
    expect(screen.getAllByTestId('attention-failure')).toHaveLength(2)
  })

  it('shows each app\'s own status and, beside it, what its monitoring says, each under its own heading, never one in place of the other', async () => {
    show()
    await waitFor(() => expect(screen.getAllByTestId('app-row')[0]).toHaveTextContent('Shop'))
    const headings = screen.getAllByRole('columnheader').map((heading) => heading.textContent)
    expect(headings.slice(0, 3)).toEqual(['App', 'Status', 'Health'])
    const [shop, books, fresh] = screen.getAllByTestId('app-row')
    expect(within(shop!).getByTestId('app-status')).toHaveTextContent(/^running$/)
    expect(within(shop!).getByTestId('app-health')).toHaveTextContent(/^Downit does not answer$/)
    expect(within(books!).getByTestId('app-status')).toHaveTextContent(/^running$/)
    expect(within(books!).getByTestId('app-health')).toHaveTextContent(/^Healthy$/)
    expect(within(fresh!).getByTestId('app-status')).toHaveTextContent(/^deploying$/)
    expect(within(fresh!).getByTestId('app-health')).toHaveTextContent(/^Not checked yet$/)
  })

  it('links an app put on the internet to the address it is at', async () => {
    const exposed = { ...shell, deployments: [{ id: 'books', name: 'Books', appType: 'audiobookshelf', clusterId: 'machine-koala', status: 'running', isExposed: true, exposureUrl: 'https://books.example.com', exposurePath: '/library', listing: { checked: true, onCluster: true } }] } as unknown as ShellContext
    show(exposed)
    const row = await screen.findByTestId('app-row')
    expect(within(row).getByRole('link', { name: 'https://books.example.com/library' })).toHaveAttribute('href', 'https://books.example.com/library')
  })

  it('says how long ago a firing alert began', async () => {
    const firing = [{ ...monitoring.firing[0]!, since: new Date(Date.now() - 3 * 3_600_000).toISOString() }]
    vi.mocked(monitoringApi.getAlerts).mockResolvedValue({ firing, episodes: [], rules: [] })
    vi.mocked(infrastructureApi.getInfrastructure).mockResolvedValue({ ...overview, monitoring: { ...monitoring, firing } })
    show()
    expect(await screen.findByRole('list', { name: 'Firing alerts' })).toHaveTextContent('Shop is not answeringsince 3h ago')
  })

  it('sends someone to My Machines to remove a cluster that is not the one Koala runs in', async () => {
    const edge: ClusterRow = { ...cluster, id: 'c2', name: 'edge', own: false }
    vi.mocked(infrastructureApi.getInfrastructure).mockResolvedValue({ ...overview, monitoring: { ...monitoring, clusters: [cluster, edge] } })
    params.kind = 'cluster'
    params.id = 'c2'
    show()
    expect(await screen.findByRole('link', { name: 'Goes when its machine is removed under My Machines' })).toHaveAttribute('href', '#/mesh')
    fireEvent.click(screen.getByRole('button', { name: /Logs/ }))
    expect(shell.openDashboard).toHaveBeenCalledWith('cluster', 'c2')
  })

  it('says why what is on a cluster could not be read, rather than showing it empty, and shows it once Try again reads it', async () => {
    params.kind = 'cluster'
    params.id = cluster.id
    vi.mocked(infrastructureApi.getClusterContents).mockRejectedValueOnce(refused('machine-koala is stopped until something runs on it'))
    show()
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.queryByTestId('workload-group-apps')).toBeNull()
    await saysItCouldNotRead('cluster contents', 'machine-koala is stopped until something runs on it', () => screen.findByTestId('workload-group-apps'))
  })

  it('says why a cluster\'s monitoring could not be read, and shows it once Try again reads it', async () => {
    params.kind = 'cluster'
    params.id = cluster.id
    vi.mocked(monitoringApi.getClusterHealth).mockRejectedValueOnce(refused('Prometheus on machine-koala is not answering since 09:00: its pod is not ready'))
    show()
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.queryByTestId('cluster-health')).toBeNull()
    await saysItCouldNotRead('monitoring', 'Prometheus on machine-koala is not answering since 09:00: its pod is not ready', () => screen.findByTestId('cluster-health'))
  })

  it('says why an app\'s monitoring could not be read, and shows it once Try again reads it', async () => {
    params.kind = 'app'
    params.id = 'books'
    vi.mocked(monitoringApi.getAppHealth).mockRejectedValueOnce(refused('Prometheus on machine-koala is not answering since 09:00: its pod is not ready'))
    show()
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.queryByTestId('app-health')).toBeNull()
    await saysItCouldNotRead('monitoring', 'Prometheus on machine-koala is not answering since 09:00: its pod is not ready', () => screen.findByTestId('app-health'))
  })

  it('says it could not read the clusters on a cluster\'s page rather than leaving out its logs and how it goes, and offers them once Try again reads them', async () => {
    const edge: ClusterRow = { ...cluster, id: 'c2', name: 'edge', own: false }
    vi.mocked(infrastructureApi.getInfrastructure).mockRejectedValueOnce(new Error('Request failed with status code 502')).mockResolvedValue({ ...overview, monitoring: { ...monitoring, clusters: [cluster, edge] } })
    params.kind = 'cluster'
    params.id = 'c2'
    show()
    await screen.findByTestId('cluster-health')
    await saysItCouldNotRead('clusters and what runs', 'Request failed with status code 502', () => screen.findByRole('link', { name: 'Goes when its machine is removed under My Machines' }))
  })

  it('says why a new length of history was not kept', async () => {
    params.kind = 'cluster'
    params.id = cluster.id
    vi.mocked(monitoringApi.setHistoryDays).mockRejectedValueOnce(refused('Prometheus could not be reconfigured: the cluster is stopped'))
    show()
    fireEvent.change(await screen.findByRole('spinbutton', { name: 'Days of history' }), { target: { value: '30' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Prometheus could not be reconfigured: the cluster is stopped')).toBeInTheDocument()
  })

  it('says why an alert could not be removed, and keeps it listed', async () => {
    params.kind = 'app'
    params.id = 'books'
    vi.mocked(monitoringApi.removeAlertRule).mockRejectedValueOnce(refused('the alert could not be removed from machine-koala: the cluster is stopped'))
    show()
    fireEvent.click(await screen.findByRole('button', { name: /Remove/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove it' }))
    const rules = screen.getByRole('list', { name: 'Alerts set' })
    expect(await within(rules).findByText('the alert could not be removed from machine-koala: the cluster is stopped')).toBeInTheDocument()
    expect(rules).toHaveTextContent('Books has not answered for 5 minutes')
  })
})
