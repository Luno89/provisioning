import { beforeEach, describe, expect, it } from 'vitest'
import { http, interceptHttp, passthrough } from '@koala/engine-core/testing/http'
import { huggingFaceServing, QWEN3_8_27B_MXFP4, servedAs } from '../../../backend/src/infrastructure/testing/hugging-face-models'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory } from '@tanstack/react-router'
import App from '../App'
import { createProvisioningRouter } from './router'
import { getSocket, useShellStore } from '../features/platform'
import { api } from '../api/client'
import { deployApp, destroyResource, patchDeploymentConfig, setDeploymentModules } from '../features/infrastructure/api/deployments'
import { EMPTY_WIZARD_DATA } from '../features/infrastructure/lib/wizard-defaults'
import { deployPayloadOf } from '../features/infrastructure/lib/deploy-payload'
import { SESSION_KEY, startBackend } from '../test/backend/site'
import { mountEngine } from '../test/backend/engine'
import { projectsOf } from '../test/backend/projects'
import { checksOf } from '../test/backend/checks'
import { runningOf } from '../test/backend/running'
import type { BenchDeps } from '../../../backend/src/checks/services/BenchService'
import { credentialsRouter } from '../../../backend/src/infrastructure/routes/credentials'
import { CredentialService } from '../../../backend/src/infrastructure/services/CredentialService'
import { DATA_KEY, machinesOf } from '../test/backend/machines'
import { mountModelsAndMachines } from '../test/backend/models'
import { outsideThisTier } from '../test/backend/outside'
import { temporalOnPaper } from '../test/backend/projects'
import { pageSocketsOf, type PageSockets } from '../test/backend/sockets'
import { toolCallParsersOn } from '../test/backend/tool-calling'
import { shown, type ShownPage } from '../test/backend/hooks'
import { deploymentsRouter } from '../../../backend/src/infrastructure/routes/deployments'
import { clustersRoutes } from '../test/backend/infrastructure'
import { identityRouter } from '../../../backend/src/instances/routes/identity'
import { AppService } from '../../../backend/src/infrastructure/services/AppService'
import { ClusterService } from '../../../backend/src/infrastructure/services/ClusterService'
import type { BuilderService } from '../../../backend/src/infrastructure/services/BuilderService'
import { TemporalBridge } from '../../../backend/src/infrastructure/services/TemporalBridge'
import { MachineClusters } from '../../../backend/src/machines/services/MachineClusters'
import { OdooReleaseService } from '../../../backend/src/releases/services/OdooReleaseService'
import type { InfrastructureService } from '../../../backend/src/infrastructure/services/InfrastructureService'
import type { AppExposureService } from '../../../backend/src/infrastructure/services/AppExposureService'
import type { OdooReleaseDeps } from '../../../backend/src/releases/services/OdooReleaseService'
import { testClusterAccess } from '../../../backend/src/infrastructure/testing/cluster-access'
import { testDataDir } from '../../../backend/src/platform/testing/data-dir'
import { encryptValue } from '../../../backend/src/platform/lib/crypto'
import { roleFromEnv } from '../../../backend/src/platform/lib/platform-role'
import { generateAppSigningKey, generateIdentityKey } from '../../../backend/src/instances/lib/identity-token'
import type { DeploymentMetadata } from '../../../backend/src/platform/lib/types'
import { DependencyStates } from '../../../backend/src/platform/services/DependencyStates'

const temporal = temporalOnPaper()
const huggingFace = interceptHttp()
beforeEach(() => {
  huggingFace.use(...huggingFaceServing(servedAs(QWEN3_8_27B_MXFP4, EMPTY_WIZARD_DATA.tabbyModel)), http.all(/^http:\/\/127\.0\.0\.1:\d+\//, () => passthrough()))
})
let sockets: PageSockets | undefined
let bridge: TemporalBridge | undefined
let machines: MachineClusters | undefined
let releases: OdooReleaseService | undefined

const SHOP_PODS = { crashing: false }
const podsOf = (crashing: boolean) => JSON.stringify({ items: [{ metadata: { name: 'shop-0' }, status: { phase: 'Running', containerStatuses: [crashing ? { name: 'web', ready: false, state: { waiting: { reason: 'CrashLoopBackOff' } } } : { name: 'web', ready: true, state: {} }] } }] })
const kubectl = async (args: readonly string[]): Promise<string> => {
  if (args.some((arg) => arg.split(',')[0] === 'namespaces')) return JSON.stringify({ items: [{ kind: 'Namespace', metadata: { name: 'shop-abcdef' } }] })
  if (args.includes('pods')) return podsOf(SHOP_PODS.crashing)
  throw new Error(`kubectl ${args.join(' ')} is not scripted here`)
}

const backend = await startBackend(async (site) => {
  const { api: router, db, io } = site
  const { parsers } = await toolCallParsersOn(site, {})
  const host = outsideThisTier<InfrastructureService>('the host\'s kubectl and helm', { getLogPath: (name: string) => `${testDataDir()}/${name}.log` })
  const clusters = new ClusterService(db, testClusterAccess(db, { dataKey: DATA_KEY, answers: kubectl }))
  bridge = new TemporalBridge(db, testDataDir(), io, DATA_KEY, clusters, { connect: async () => temporal.client, toolCalling: parsers })
  await bridge.start()
  machines = new MachineClusters({ store: db.infrastructure, accounts: db.accounts, dataKey: DATA_KEY, io })
  releases = new OdooReleaseService({ dependencies: new DependencyStates({ process: 'backend', described: ['mongo', 'temporal'] }),
    store: db,
    decide: outsideThisTier<{ decide: OdooReleaseDeps['decide'] }>('the release decider').decide,
    runs: outsideThisTier<OdooReleaseDeps['runs']>('the release runs'),
    chartAt: outsideThisTier<{ chartAt: OdooReleaseDeps['chartAt'] }>('Gitea').chartAt,
    io,
  })
  router.use('/identity', identityRouter({ servesTenants: true }))
  router.use('/clusters', clustersRoutes(clusters))
  router.use('/deployments', deploymentsRouter({
    appService: new AppService(db, host, clusters, outsideThisTier<BuilderService>('docker, which builds an app\'s modules into its image')),
    clusterService: clusters,
    appExposureService: outsideThisTier<AppExposureService>('app exposure, which writes the edge\'s routes'),
    temporalBridge: bridge,
    toolCalling: parsers,
    db,
    io,
  }))
  router.use('/credentials', credentialsRouter({ credentialService: new CredentialService(db, DATA_KEY), publicUrl: site.origin, appUrl: site.origin, sessionKey: SESSION_KEY, googleDrive: { off: 'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not set, so backups to Google Drive are off' } }))
  mountEngine(site)
  mountModelsAndMachines(site, await machinesOf(site))
  const side = await projectsOf(site)
  const checks = checksOf(site, side, {
    idleTimer: outsideThisTier<{ idle: BenchDeps['idleTimer'] }>('the bench\'s idle timer, a Temporal workflow').idle,
    modelMissing: (ownerId) => side.models.missing(ownerId),
  })
  runningOf(site, { bridge, clusters, side, checks })
  sockets =pageSocketsOf(site, roleFromEnv({ ROLE: 'root', ROOT_IDENTITY_KEY: generateIdentityKey() , ROOT_APP_SIGNING_KEY: generateAppSigningKey()}))
}, { role: 'instance' })

const owner = await backend.signIn()
await sockets!.open()
const { db } = backend
const app = (id: string, fields: Partial<DeploymentMetadata> = {}): DeploymentMetadata => ({ id, name: id, namespace: `${id}-abcdef`, clusterId: 'machine-desk', strategy: 'native', status: 'running', modules: [], storage: {}, ownerId: owner.id, deploymentId: `${id}-stack`, appType: 'hermes', ...fields })
await db.infrastructure.saveCluster({ id: 'machine-desk', name: 'desk', status: 'stopped', ownerId: owner.id, machineId: 'desk', capacity: { cpuCores: 16, ramGb: 64 }, gpus: [{ vendor: 'nvidia', model: 'NVIDIA GeForce RTX 3090', memoryMiB: 24576, resource: 'nvidia.com/gpu', count: 2, runtime: true }], gpuProblems: [] })
await db.infrastructure.saveCluster({ id: 'machine-rack', name: 'rack', status: 'healthy', ownerId: owner.id, machineId: 'rack', kubeconfigEnc: encryptValue('apiVersion: v1', DATA_KEY) })
await db.infrastructure.saveCluster({ id: 'machine-laptop', name: 'laptop', status: 'stopped', ownerId: owner.id, machineId: 'laptop' })
for (const seeded of [
  app('hermes'), app('books', { appType: 'palworld', storage: { data: '20Gi' } }), app('old'), app('side'), app('erp', { appType: 'odoo', webRepo: 'odoo', webTag: '18', dbRepo: 'postgres', dbTag: '16' }),
  app('shop', { clusterId: 'machine-rack' }), app('travels', { clusterId: 'machine-laptop' }),
  app('odoo-p1', { appType: 'odoo', status: 'deploying', gitappProjectId: 'p1' }),
]) await db.infrastructure.saveDeployment(seeded)
await bridge!.followWork()
await releases!.start()

const workOf = async (name: string): Promise<string> => {
  const found = (await db.infrastructure.getDeployments()).find((dep) => dep.name === name)?.temporalWorkflowId
  if (!found) throw new Error(`${name} names no workflow: ${JSON.stringify([...temporal.workflows.keys()])}`)
  return found
}
const rowOf = (name: string) => screen.queryAllByTestId('app-row').find((tr) => within(tr).queryByRole('link', { name })) ?? null
const statusOf = (name: string, status: string, health: string) => {
  const row = rowOf(name)
  if (!row) return null
  const shown = within(row).getByTestId('app-status')
  return shown.textContent === status && within(row).getByTestId('app-health').textContent === health ? shown : null
}
const STOPPED_DESK = 'Stopped until neededits cluster its machine stops it while nothing runs on it'
const RACK_UNMEASURED = 'its cluster the Prometheus its machine sends to does not answer (this Koala runs in no cluster of its own for its machines to send to)'
const BEING_DEPLOYED = 'Getting monitoringit is being deployed'
const DEPLOY_FAILED = 'Downits deploy failed'
const NOT_MONITORED = 'Not checked yet'

const toldByTheBackend = (act: () => Promise<unknown>) => async (): Promise<void> => {
  const told = new Promise<void>((done) => { getSocket().once('deployment-updated', () => done()) })
  await act()
  await told
}

type Shows = { app: string; status: string; health: string; reason?: string; failure?: string } | { app: string; gone: true }

interface StatusChange {
  change: string
  act: () => Promise<unknown>
  shows: Shows
}

const changes: StatusChange[] = [
  { change: 'a deploy starts', act: () => deployApp(deployPayloadOf({ ...EMPTY_WIZARD_DATA, name: 'qwen', clusterId: 'machine-desk', appType: 'tabbyapi' })), shows: { app: 'qwen', status: 'deploying', health: BEING_DEPLOYED } },
  { change: 'a deploy ends running', act: toldByTheBackend(async () => temporal.complete(await workOf('qwen'), { workload: 'healthy' })), shows: { app: 'qwen', status: 'running', health: STOPPED_DESK } },
  { change: 'a re-apply of its settings starts', act: () => patchDeploymentConfig('hermes', { webTag: 'v2' }), shows: { app: 'hermes', status: 'deploying', health: BEING_DEPLOYED } },
  { change: 'a re-apply of its settings ends cancelled', act: toldByTheBackend(async () => temporal.client.workflow.getHandle(await workOf('hermes')).cancel()), shows: { app: 'hermes', status: 'failed', health: DEPLOY_FAILED, failure: 'its workflow was cancelled' } },
  { change: 'a disk resize starts', act: () => api.patch('/deployments/books/storage', { storage: { data: '30Gi' } }), shows: { app: 'books', status: 'deploying', health: BEING_DEPLOYED } },
  { change: 'a disk resize ends with the workload unhealthy', act: toldByTheBackend(async () => temporal.complete(await workOf('books'), { workload: 'unhealthy', workloadReason: 'books-0: CrashLoopBackOff' })), shows: { app: 'books', status: 'unhealthy', health: 'Downbooks-0: CrashLoopBackOff; its cluster its machine stops it while nothing runs on it', reason: 'books-0: CrashLoopBackOff' } },
  { change: 'a destroy starts', act: () => destroyResource('old'), shows: { app: 'old', status: 'destroying', health: NOT_MONITORED } },
  { change: 'a destroy ends', act: toldByTheBackend(async () => temporal.complete(await workOf('old'), {})), shows: { app: 'old', gone: true } },
  { change: 'reconciliation finds its workload crashing', act: async () => { SHOP_PODS.crashing = true; await bridge!.checkApps() }, shows: { app: 'shop', status: 'unhealthy', health: `Downshop-0: CrashLoopBackOff; ${RACK_UNMEASURED}`, reason: 'shop-0: CrashLoopBackOff' } },
  { change: 'reconciliation finds its workload well again', act: async () => { SHOP_PODS.crashing = false; await bridge!.checkApps() }, shows: { app: 'shop', status: 'running', health: `Unreachable${RACK_UNMEASURED}` } },
  { change: 'a module update cannot build its image', act: () => setDeploymentModules('erp', ['sale']), shows: { app: 'erp', status: 'failed', health: DEPLOY_FAILED } },
  {
    change: 'another process starts removing it',
    act: async () => {
      await temporal.starter.start('executeDestroyAppWorkflow', { workflowId: 'destroy-side', taskQueue: 'cluster', args: [], memo: {} } as never)
      await db.infrastructure.saveDeploymentInfo({ id: 'side', status: 'destroying', temporalWorkflowId: 'destroy-side' })
    },
    shows: { app: 'side', status: 'destroying', health: NOT_MONITORED },
  },
  { change: 'its machine is removed', act: () => machines!.forget({ id: 'laptop', ownerId: owner.id }), shows: { app: 'travels', gone: true } },
  {
    change: 'its project\'s release goes live',
    act: toldByTheBackend(() => db.releases.saveOdooRelease({ id: 'r1', ownerId: owner.id, projectId: 'p1', pipelineRunId: 'run-1', commit: 'abc', image: 'reg/p1:abc', state: 'live', host: 'p1.koala.test', startedAt: '2026-11-18T10:00:00.000Z', updatedAt: '2026-11-18T10:05:00.000Z', toldAt: '2026-11-18T10:00:00.000Z' })),
    shows: { app: 'odoo-p1', status: 'running', health: STOPPED_DESK },
  },
]

async function seen(page: ShownPage, shows: Shows, act: () => Promise<unknown>): Promise<void> {
  if ('gone' in shows) {
    await shown(() => (rowOf(shows.app) ? null : rowOf('hermes')), page, act)
    expect(rowOf(shows.app)).toBeNull()
    return
  }
  const status = await shown(() => statusOf(shows.app, shows.status, shows.health), page, act)
  expect(status.textContent).toBe(shows.status)
  expect(within(rowOf(shows.app)!).getByTestId('app-health').textContent).toBe(shows.health)
  if (shows.reason !== undefined) expect(status.getAttribute('title')).toBe(shows.reason)
  if (shows.failure !== undefined) expect(within(rowOf(shows.app)!).getByTestId('app-failure').textContent).toBe(shows.failure)
}

const openApps = async (): Promise<ShownPage> => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createProvisioningRouter(createMemoryHistory({ initialEntries: ['/infrastructure/apps'] }))
  render(<QueryClientProvider client={client}><App router={router} /></QueryClientProvider>)
  const page: ShownPage = { client, followsSocket: true }
  const sessionRead = () => new Promise<void>((resolve) => {
    const stop = useShellStore.subscribe((state) => { if (!state.authLoading) { stop(); resolve() } })
    if (!useShellStore.getState().authLoading) { stop(); resolve() }
  })
  await shown(() => rowOf('hermes'), page, async () => { await router.load(); await sessionRead() })
  await waitFor(() => { expect(client.isFetching()).toBe(0) })
  expect(client.getQueryCache().getAll().filter((query) => query.state.status === 'error').map((query) => `${JSON.stringify(query.queryKey)}: ${(query.state.error as Error).message}`)).toEqual([])
  return page
}

describe('the apps a person has open follow every change to their status, told by the backend', () => {
  it.each(changes)('shows it as $change', async ({ act, shows }) => {
    const page = await openApps()
    await seen(page, shows, act)
  })
})

describe('the apps a person has open follow their machines, told by the backend', () => {
  it('says an app cannot be checked just now the moment its machine goes offline', async () => {
    const page = await openApps()
    const notChecked = await shown(() => { const row = rowOf('shop'); return row && within(row).queryByTestId('app-not-checked') }, page, () => machines!.offline('rack', () => false))
    expect(notChecked.textContent).toBe('Not checked just now, so this may be out of date: rack is offline; what needs it waits for it to come online')
  })
})

describe('deploying an app from the apps page', () => {
  it('closes the wizard and opens the new app\'s dashboard once the backend took the deploy', async () => {
    const page = await openApps()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: /Deploy an app/ }))
    await user.selectOptions(screen.getByLabelText(/target cluster/i), 'machine-rack')
    await user.selectOptions(screen.getByLabelText(/application type/i), 'wordpress')
    for (let next = screen.queryByRole('button', { name: /^Next/ }); next; next = screen.queryByRole('button', { name: /^Next/ })) await user.click(next)
    const close = await shown(() => (screen.queryByText('Deployment Wizard') ? null : screen.queryByRole('button', { name: 'Close dashboard' })), page, () => user.click(screen.getByRole('button', { name: /Initiate Deployment/ })))
    expect(close.getAttribute('aria-label')).toBe('Close dashboard')
    expect((await db.infrastructure.getDeployments()).some((dep) => dep.name === 'Wordpress-Production' && dep.clusterId === 'machine-rack')).toBe(true)
  })
})
