import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as homeApi from '../api/home'
import type { HomeLine, HomeView } from '../api/home'
import * as infrastructureApi from '../../infrastructure/api/infrastructure'
import * as approvalsApi from '../../engine/api/pending-approvals'
import * as poisoningApi from '../../engine/api/poisoning'
import { NeedsYou } from './NeedsYou'

vi.mock('../api/home', async (orig) => ({ ...(await orig<typeof homeApi>()), getHome: vi.fn() }))
vi.mock('../../infrastructure/api/infrastructure', async (orig) => ({
  ...(await orig<typeof infrastructureApi>()),
  clearFailures: vi.fn(async (ids?: string[]) => ids?.length ?? 2),
}))
vi.mock('../../engine/api/pending-approvals', async (orig) => ({
  ...(await orig<typeof approvalsApi>()),
  decideApproval: vi.fn(async () => ({})),
}))
vi.mock('../../engine/api/poisoning', async (orig) => ({
  ...(await orig<typeof poisoningApi>()),
  dismissSignal: vi.fn(async () => ({})),
  retireFromSignal: vi.fn(async () => ({ retired: 2, signal: {} })),
}))

const show = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <NeedsYou />
  </QueryClientProvider>,
)

const refused = (error: string) => Object.assign(new Error('Request failed with status code 503'), { response: { status: 503, data: { error } } })

const home = (lines: HomeLine[], unread: HomeView['needsYou']['unread'] = []): HomeView =>
  ({ needsYou: { count: lines.length, lines, unread }, checkedAt: new Date().toISOString() })

const shows = (lines: HomeLine[], unread: HomeView['needsYou']['unread'] = []) => {
  vi.mocked(homeApi.getHome).mockResolvedValue(home(lines, unread))
  show()
}

const KOALA = { kind: 'settings', section: 'koala' } as const

const failures: HomeLine[] = [
  { id: 'failure:run:r1', kind: 'failure', failure: { id: 'run:r1', workflowId: 'r1', kind: 'tree', title: 'Tree run: Shop', opens: { kind: 'tree', id: 't1' }, reason: 'the executor could not start its sandbox', failedAt: new Date(Date.now() - 3_600_000).toISOString() }, opens: { kind: 'plan', id: 't1' } },
  { id: 'failure:run:r2', kind: 'failure', failure: { id: 'run:r2', workflowId: 'r2', kind: 'memory-keeper', title: 'The memory keeper, reading Labels', opens: { kind: 'temporal', id: 'r2' }, reason: 'the model did not answer', failedAt: new Date(Date.now() - 7_200_000).toISOString() }, opens: { kind: 'activity' } },
]

const everything: HomeLine[] = [
  { id: 'waiting:release-p1', kind: 'waiting', item: { workflowId: 'release-p1', kind: 'release', title: 'Releasing Books: abc12345 waits for you on its card', since: 'then', opens: { kind: 'project', id: 'p1' }, cancel: { via: 'run' }, waitsFor: ['decide'] }, opens: { kind: 'project', id: 'p1' } },
  { id: 'cluster-unread:machine-desk', kind: 'cluster-unread', cluster: { clusterId: 'machine-desk', clusterName: 'desk', problem: 'it does not answer (connection refused)' }, opens: { kind: 'machine', id: 'machine-desk', tab: 'details' } },
  { id: 'health:app:shop', kind: 'health', item: { subject: { kind: 'app', id: 'shop', name: 'Shop' }, state: 'down', reasons: ['it does not answer'] }, opens: { kind: 'app', id: 'shop' } },
  { id: 'health:cluster:machine-koala', kind: 'health', item: { subject: { kind: 'cluster', id: 'machine-koala', name: 'machine-koala' }, state: 'warning', reasons: ['the disk is 95% full'] }, opens: { kind: 'machine', id: 'machine-koala', tab: 'details' } },
  { id: 'workload:machine-koala/searxng/Deployment/searxng', kind: 'workload', workload: { namespace: 'searxng', kind: 'Deployment', name: 'searxng', group: 'other', about: { kind: 'other' }, pods: { total: 1, ready: 0 }, state: 'down', reasons: ['it keeps crashing'], restarts: 12, clusterId: 'machine-koala', clusterName: 'machine-koala' }, opens: { kind: 'machine', id: 'machine-koala', tab: 'details' } },
  ...failures,
  { id: 'alert:machine-koala:k', kind: 'alert', alert: { key: 'k', name: 'AppProbeDown', summary: 'Shop is not answering', about: { kind: 'app', deploymentId: 'shop' }, severity: 'warning', clusterId: 'machine-koala' }, opens: { kind: 'app', id: 'shop' } },
]

describe('Needs you, on Home', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('counts what needs the person in its heading and lists it in the order the backend gave, each line leading where the backend said', async () => {
    shows(everything)
    const list = await screen.findByRole('list', { name: 'Needs you' })
    expect(screen.getByRole('heading', { name: 'Needs you · 8' })).toBeInTheDocument()
    expect(within(list).getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
      '#/projects/p1',
      '#/machines/machine-desk/details',
      '#/apps/shop',
      '#/machines/machine-koala/details',
      '#/machines/machine-koala/details',
      '#/projects/t1',
      '#/activity',
      '#/apps/shop',
    ])
    expect(within(list).getByText('waits for your answer')).toBeInTheDocument()
    expect(within(list).getByTestId('attention-cluster-unread')).toHaveTextContent('Cluster unavailabledeskWhat runs on it could not be read: it does not answer (connection refused).')
    expect(within(list).getByTestId('attention-workload')).toHaveTextContent('searxng on machine-koala')
    expect(within(list).getByTestId('attention-workload')).toHaveTextContent('it keeps crashing')
    expect(within(list).getAllByTestId('attention-failure')[0]).toHaveTextContent('the executor could not start its sandbox')
    expect(within(list).getAllByTestId('attention-health')[0]).toHaveTextContent('Shop')
    expect(within(list).getAllByTestId('attention-health')[0]).toHaveTextContent('it does not answer')
    expect(within(list).getByTestId('attention-alert')).toHaveTextContent('Shop is not answering')
  })

  it('allows or refuses a command Koala asks to run, from the line', async () => {
    shows([{ id: 'approval:a1', kind: 'approval', approval: { id: 'a1', leafId: 'l1', command: 'npm install --save-dev vitest', createdAt: new Date().toISOString() } }])
    const line = await screen.findByTestId('needs-approval')
    expect(line).toHaveTextContent('Koala asks to run a command on your machine')
    expect(line).toHaveTextContent('npm install --save-dev vitest')
    fireEvent.click(within(line).getByRole('button', { name: 'Allow npm install --save-dev vitest' }))
    await waitFor(() => expect(approvalsApi.decideApproval).toHaveBeenCalledWith('a1', 'approved'))
    fireEvent.click(within(line).getByRole('button', { name: 'Refuse npm install --save-dev vitest' }))
    await waitFor(() => expect(approvalsApi.decideApproval).toHaveBeenCalledWith('a1', 'denied'))
    await waitFor(() => expect(homeApi.getHome).toHaveBeenCalledTimes(3))
  })

  it('says why a command could not be allowed, and keeps it listed', async () => {
    vi.mocked(approvalsApi.decideApproval).mockRejectedValueOnce(refused('the run that asked is gone'))
    shows([{ id: 'approval:a1', kind: 'approval', approval: { id: 'a1', leafId: 'l1', command: 'npm ci', createdAt: new Date().toISOString() } }])
    fireEvent.click(await screen.findByRole('button', { name: 'Allow npm ci' }))
    expect(await screen.findByText('the run that asked is gone')).toBeInTheDocument()
    expect(screen.getByTestId('needs-approval')).toBeInTheDocument()
  })

  it('says who named the person, in which project and room and in what words, opening the room', async () => {
    shows([{ id: 'named:channel-p1:m1', kind: 'named', message: { conversationId: 'channel-p1', messageId: 'm1', projectId: 'p1', project: 'Shop ERP', room: 'general', title: '# general', by: 'sam@example.com', said: '@ann can the slip show the phone number?', at: new Date().toISOString() }, opens: { kind: 'room', projectId: 'p1', room: 'general' } }])
    const line = await screen.findByTestId('needs-named')
    expect(line).toHaveTextContent('sam@example.com named you in Shop ERP')
    expect(line).toHaveTextContent('“@ann can the slip show the phone number?” · just now in # general')
    expect(within(line).getByRole('link')).toHaveAttribute('href', '#/projects/p1')
    expect(within(line).getByRole('link')).toHaveTextContent('Open the room')
  })

  it('names a story ready for review with its plan, opening the story', async () => {
    shows([{ id: 'review:l1', kind: 'review', story: { leafId: 'l1', title: 'Invoice footer', branchId: 'b1', treeId: 't1', plan: 'Shop ERP', claimedAt: new Date().toISOString() }, opens: { kind: 'story', treeId: 't1', branchId: 'b1', leafId: 'l1' } }])
    const line = await screen.findByTestId('needs-review')
    expect(line).toHaveTextContent('Ready for your review')
    expect(line).toHaveTextContent('Invoice footer')
    expect(line).toHaveTextContent('Shop ERP · Koala says it is done and shows its evidence.')
    expect(within(line).getByRole('link', { name: 'Review Invoice footer' })).toHaveAttribute('href', '#/projects/t1/board/b1/l1')
  })

  it('names a release that waits for a yes with its project and commit, opening the project\'s releases', async () => {
    shows([{ id: 'release:r1', kind: 'release', release: { id: 'r1', projectId: 'p1', project: 'Shop', commit: 'abcdef123456', since: '2026-12-28T08:00:00Z' }, opens: { kind: 'project', id: 'p1', tab: 'releases' } }])
    const line = await screen.findByTestId('needs-release')
    expect(line).toHaveTextContent('Waits for your yes')
    expect(line).toHaveTextContent('A release of Shop')
    expect(line).toHaveTextContent(/abcdef12 is on its preview since .*2026.*; it goes live when you say so\./)
    expect(within(line).getByRole('link', { name: 'Open its releases: A release of Shop' })).toHaveAttribute('href', '#/projects/p1/releases')
  })

  it('names a design that waits for a yes with its project and room, opening the room', async () => {
    shows([{ id: 'design:d1', kind: 'design', design: { designId: 'd1', title: 'Portal colours', projectId: 'p1', project: 'Shop', room: 'c1', roomTitle: 'Portal talk', since: new Date().toISOString() }, opens: { kind: 'room', projectId: 'p1', room: 'c1' } }])
    const line = await screen.findByTestId('needs-design')
    expect(line).toHaveTextContent('Waits for a yes')
    expect(line).toHaveTextContent('A design waits for a yes in Shop')
    expect(line).toHaveTextContent('Portal colours · just now in Portal talk')
    expect(within(line).getByRole('link')).toHaveAttribute('href', '#/projects/p1/talk/c1')
  })

  it('shows root not answering with where it is and what still works, on an instance that cannot reach it', async () => {
    shows([
      { id: 'dependency:root', kind: 'dependency', downs: [{ dependency: 'root', name: 'Koala\'s root', since: '2026-10-29T10:00:00.000Z', reason: 'this instance\'s connection to it is closed', process: 'backend', where: 'https://app.koala.dev' }], opens: KOALA },
      { id: 'dependency:gitea', kind: 'dependency', downs: [{ dependency: 'gitea', name: 'Gitea', since: '2026-10-29T09:00:00.000Z', reason: 'it refused the connection (ECONNREFUSED)', process: 'worker-engine' }], opens: KOALA },
    ])
    const item = await screen.findByTestId('attention-root')
    expect(item).toHaveTextContent('Root not answering')
    expect(item).toHaveTextContent('https://app.koala.dev')
    expect(item).toHaveTextContent(/everything here keeps running/)
    expect(within(screen.getByRole('list', { name: 'Needs you' })).getAllByRole('listitem')[0]).toBe(item)
  })

  it('lists a dependency that is not answering once, since when and why, naming every process that saw it', async () => {
    shows([{
      id: 'dependency:minio', kind: 'dependency', opens: KOALA, downs: [
        { dependency: 'minio', name: 'file storage (MinIO)', since: '2026-10-29T09:00:00.000Z', reason: 'it refused the connection (ECONNREFUSED)', process: 'backend' },
        { dependency: 'minio', name: 'file storage (MinIO)', since: '2026-10-29T09:02:00.000Z', reason: 'it refused the connection (ECONNREFUSED)', process: 'worker-engine' },
      ],
    }])
    const item = await screen.findByTestId('attention-dependency')
    expect(screen.getAllByTestId('attention-dependency')).toHaveLength(1)
    expect(item).toHaveTextContent('Not answering')
    expect(item).toHaveTextContent(/File storage \(MinIO\) isn't answering since .+: it refused the connection \(ECONNREFUSED\)/)
    expect(item).toHaveTextContent('Seen by this Koala\'s backend and the engine worker')
    expect(within(item).getByRole('link', { name: 'See Koala\'s health: file storage (MinIO)' })).toHaveAttribute('href', '#/settings/koala')
  })

  it('lists a dependency that refused work for good apart from one that is not answering, saying it will not be tried again', async () => {
    shows([
      { id: 'dependency:gitea', kind: 'dependency', opens: KOALA, downs: [{ dependency: 'gitea', name: 'Gitea', since: '2026-10-29T09:00:00.000Z', reason: 'it refused the connection (ECONNREFUSED)', process: 'worker-engine' }] },
      { id: 'dependency:gitea:refused', kind: 'dependency', opens: KOALA, downs: [{ dependency: 'gitea', name: 'Gitea', since: '2026-10-29T09:05:00.000Z', reason: 'it refused the request (401)', process: 'backend', refused: true }] },
    ])
    const item = await screen.findByTestId('attention-dependency-refused')
    expect(item).toHaveTextContent('Refused')
    expect(item).toHaveTextContent('Gitea refused, will not retry: it refused the request (401)')
    expect(item).toHaveTextContent('Seen by this Koala\'s backend')
    expect(screen.getByTestId('attention-dependency')).toHaveTextContent('Not answering')
    expect(screen.queryByText(/Everything is healthy/)).toBeNull()
  })

  it('names each thing the backend could not read, and why, rather than calling everything healthy', async () => {
    shows([], [
      { what: 'what the workers see of their dependencies', why: 'connection to 127.0.0.1:27017 closed' },
      { what: 'whether your apps took every logout', why: 'root answered 503' },
    ])
    const notices = await screen.findAllByRole('alert')
    expect(notices.map((notice) => notice.textContent)).toEqual([
      'Koala could not read what the workers see of their dependencies, so anything it would list is missing here: connection to 127.0.0.1:27017 closedTry again',
      'Koala could not read whether your apps took every logout, so anything it would list is missing here: root answered 503Try again',
    ])
    expect(screen.queryByText(/Everything is healthy/)).toBeNull()
    expect(screen.getByRole('heading', { name: 'Needs you' })).toBeInTheDocument()
    fireEvent.click(within(notices[0]!).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(homeApi.getHome).toHaveBeenCalledTimes(2))
  })

  it('says when sandboxes\' egress proxy still holds old grants, since when and why', async () => {
    shows([{ id: 'egress', kind: 'egress', behind: { since: '2026-11-17T10:00:00.000Z', reason: 'it refused the connection (ECONNREFUSED)' }, opens: KOALA }])
    const item = await screen.findByTestId('attention-egress-behind')
    expect(item).toHaveTextContent('Not synced')
    expect(item).toHaveTextContent(/Sandboxes' egress proxy still holds grants from before .*2026.*: it refused the connection \(ECONNREFUSED\)/)
    expect(screen.queryByText(/Everything is healthy/)).toBeNull()
  })

  it('says when the person\'s memories stopped being consolidated, since when and why, opening Agents', async () => {
    shows([{ id: 'memory-keeping', kind: 'memory-keeping', down: { since: '2026-11-18T09:00:00.000Z', reason: 'Qdrant "vectors" is deployed but not answering: its pod is not ready' }, opens: { kind: 'agents' } }])
    const item = await screen.findByTestId('attention-memory-keeping')
    expect(item).toHaveTextContent('Not consolidated')
    expect(item).toHaveTextContent('Your memories')
    expect(item).toHaveTextContent(/Koala has not consolidated your memories since .*2026.*: Qdrant "vectors" is deployed but not answering: its pod is not ready/)
    expect(within(item).getByRole('link', { name: 'Open Agents: Your memories' })).toHaveAttribute('href', '#/agents')
  })

  it('names each project bound to a MinIO app Koala no longer deploys, opening the project', async () => {
    shows([{ id: 'withdrawn:p1:d1', kind: 'withdrawn', bound: { projectId: 'p1', projectName: 'Shop', appId: 'd1', appName: 'files', reason: 'Shop is bound to files, a MinIO app Koala no longer deploys: bind koala-store, Koala\'s own store, in its place, or its next deploy is refused' }, opens: { kind: 'project', id: 'p1' } }])
    const item = await screen.findByTestId('attention-bound-to-withdrawn')
    expect(item).toHaveTextContent('Store no longer offered')
    expect(item).toHaveTextContent('Shop')
    expect(item).toHaveTextContent('Shop is bound to files, a MinIO app Koala no longer deploys: bind koala-store, Koala\'s own store, in its place, or its next deploy is refused')
    expect(within(item).getByRole('link')).toHaveAttribute('href', '#/projects/p1')
  })

  it('names each app that has not taken root\'s logout of someone, since when and why, opening the app\'s people', async () => {
    shows([{ id: 'app-logout:dep-chat:then:cy@example.com', kind: 'app-logout', logout: { app: 'dep-chat', name: 'chat sign-in', email: 'cy@example.com', why: 'app-role-lowered', since: '2026-12-20T09:00:00.000Z', attempts: 3, lastError: 'answered 502', lastTriedAt: '2026-12-20T09:05:00.000Z' }, opens: { kind: 'app', id: 'dep-chat', tab: 'people' } }])
    const item = await screen.findByTestId('attention-app-logout')
    expect(item).toHaveTextContent('Still signed in')
    expect(item).toHaveTextContent('chat sign-in')
    expect(item).toHaveTextContent(/cy@example\.com may still be signed in to chat sign-in: their role on the app was lowered .*2026.*\. Root has tried 3 times and keeps trying\. Last try: answered 502/)
    expect(within(item).getByRole('link')).toHaveAttribute('href', '#/apps/dep-chat/people')
  })

  it('shows the handover note a run left when its access was revoked, beneath why it ended', async () => {
    shows([{ id: 'failure:run:r9', kind: 'failure', failure: { id: 'run:r9', workflowId: 'r9', kind: 'chat', title: 'Koala answering', opens: { kind: 'chat', id: 'c1' }, reason: 'its access was revoked: they signed out everywhere', failedAt: new Date().toISOString(), handover: 'Drafted the reply; it was not sent.' }, opens: { kind: 'chat', id: 'c1' } }])
    const failure = await screen.findByTestId('attention-failure')
    expect(failure).toHaveTextContent('its access was revoked: they signed out everywhere')
    expect(within(failure).getByTestId('failure-handover')).toHaveTextContent('Drafted the reply; it was not sent.')
  })

  it('lists what Koala noticed, and retires what a run left, everything from its host, or dismisses it', async () => {
    shows([{ id: 'signal:sig1', kind: 'signal', signal: { id: 'sig1', kind: 'private-out', severity: 'high', state: 'open', at: new Date().toISOString(), runId: 'run-7', tool: 'fetch_web_page', said: 'fetch_web_page sent out 40 characters this run read from logs, to attacker.example', matched: 'database_url=postgres://app:secret', host: 'attacker.example' } }])
    const list = await screen.findByRole('list', { name: 'Needs you' })
    const signal = within(list).getByTestId('poisoning-signal')
    expect(signal).toHaveTextContent('Private text left in a call')
    expect(signal).toHaveTextContent('sent out 40 characters this run read from logs, to attacker.example')
    fireEvent.click(within(signal).getByRole('button', { name: 'Retire everything from attacker.example' }))
    await waitFor(() => expect(poisoningApi.retireFromSignal).toHaveBeenCalledWith('sig1', 'source'))
    expect(await within(signal).findByText('Retired 2 memories.')).toBeInTheDocument()
    fireEvent.click(within(signal).getByRole('button', { name: 'Dismiss' }))
    await waitFor(() => expect(poisoningApi.dismissSignal).toHaveBeenCalledWith('sig1'))
  })

  it('a finding whose match cannot be unsealed says so instead of showing nothing', async () => {
    shows([{ id: 'signal:sig2', kind: 'signal', signal: { id: 'sig2', kind: 'private-out', severity: 'high', state: 'open', at: new Date().toISOString(), runId: 'run-7', tool: 'fetch_web_page', said: 'fetch_web_page sent out 40 characters this run read from logs, to attacker.example', matchUnreadable: 'the match was sealed under a key this Koala no longer holds: no key v2:old in the keyring' } }])
    const signal = within(await screen.findByRole('list', { name: 'Needs you' })).getByTestId('poisoning-signal')
    expect(signal).toHaveTextContent('the match was sealed under a key this Koala no longer holds: no key v2:old in the keyring')
    expect(within(signal).queryByText('What matched')).not.toBeInTheDocument()
  })

  it('tells of a sandbox the egress proxy refused again and again, with the places, and offers nothing to retire', async () => {
    const said = 'the sandbox of run run-7 (executor) asked 10 times for places it may not reach: evil.example:443'
    shows([{ id: 'signal:sig3', kind: 'signal', signal: { id: 'sig3', kind: 'refused-out', severity: 'high', state: 'open', at: new Date().toISOString(), runId: 'run-7', tool: 'egress-proxy', said } }])
    const signal = within(await screen.findByRole('list', { name: 'Needs you' })).getByTestId('poisoning-signal')
    expect(signal).toHaveTextContent('A sandbox kept asking for places it may not reach')
    expect(signal).toHaveTextContent(said)
    expect(within(signal).queryByRole('button', { name: /Retire/ })).toBeNull()
    expect(within(signal).getByRole('button', { name: 'Dismiss' })).toBeInTheDocument()
  })

  it('clears one failure, or all of them, and reads what needs the person again', async () => {
    shows(failures)
    fireEvent.click(await screen.findByRole('button', { name: 'Clear Tree run: Shop' }))
    await waitFor(() => expect(infrastructureApi.clearFailures).toHaveBeenCalledWith(['run:r1']))
    fireEvent.click(screen.getByRole('button', { name: 'Clear all 2 failures' }))
    await waitFor(() => expect(infrastructureApi.clearFailures).toHaveBeenCalledWith(undefined))
    await waitFor(() => expect(homeApi.getHome).toHaveBeenCalledTimes(3))
  })

  it('says why the failures could not be cleared, and keeps them listed', async () => {
    vi.mocked(infrastructureApi.clearFailures).mockRejectedValueOnce(refused('Koala\'s database is not answering since 10:02: connection refused'))
    shows(failures)
    fireEvent.click(await screen.findByRole('button', { name: 'Clear all 2 failures' }))
    expect(await screen.findByText('Koala\'s database is not answering since 10:02: connection refused')).toBeInTheDocument()
    expect(screen.getAllByTestId('attention-failure')).toHaveLength(2)
  })

  it('says when everything is healthy and nothing waits', async () => {
    shows([])
    expect(await screen.findByText('Everything is healthy, and nothing waits on you.')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Needs you' })).toBeInTheDocument()
  })

  it('says it could not read what needs the person, rather than that everything is healthy, and shows it once Try again reads it', async () => {
    vi.mocked(homeApi.getHome).mockRejectedValueOnce(new Error('Request failed with status code 502')).mockResolvedValue(home(failures))
    show()
    const notices = await screen.findAllByRole('alert')
    expect(notices.map((shown) => shown.textContent)).toEqual(['Koala could not read its list of what needs you: Request failed with status code 502Try again'])
    expect(screen.queryByText(/Everything is healthy/)).toBeNull()
    fireEvent.click(within(notices[0]!).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('list', { name: 'Needs you' })).toBeInTheDocument()
  })

  it('says how long ago a firing alert began', async () => {
    shows([{ id: 'alert:c:k', kind: 'alert', alert: { key: 'k', name: 'AppProbeDown', summary: 'Shop is not answering', about: { kind: 'app', deploymentId: 'shop' }, severity: 'warning', clusterId: 'c', since: new Date(Date.now() - 3 * 3_600_000).toISOString() }, opens: { kind: 'app', id: 'shop' } }])
    expect(await screen.findByTestId('attention-alert')).toHaveTextContent('AlertShop is not answeringsince 3h ago')
  })
})
