import { describe, expect, it, vi } from 'vitest'
vi.mock('../../../api/client', async (importOriginal) => (await import('../../../test/mocked-api')).mockedApi(importOriginal, 'get', 'post', 'patch', 'put', 'delete'))
import { getAppSchema } from './app-schemas'
import { dismissAccess, grantAccess } from './cluster-access'
import { clusterDashboardUrl, getGpuStatus } from './clusters'
import { deleteCredentials, deleteLlmCredentials, getCredentials, saveCredentials, validateCredentials } from './credentials'
import {
  askAgain, createAppOAuthClient, destroyResource, exposeDeployment, getAppOAuthClients, getAppSignIn, getDeploymentPods, getDiagnostics,
  getHelmStatus, getInitialLogs, getResourcePlan, patchDeploymentConfig, revokeAppOAuthClient, setDeploymentModules, setExposurePath,
  setPublicAccess, setSignInUpAgain, unexposeDeployment, withdrawAsk,
} from './deployments'
import { allowEgress, dismissEgress, revokeEgress } from './egress'
import { getClusterContents } from './infrastructure'
import { cancelRunning } from './running'
import { buyServer, cancelServerOrder, getServerOrder, revealSetupCode, revealSshKey } from './server-orders'
import { cancelWorkflow, getWorkflow } from './temporal'
import { getVpsCatalog } from './vps-catalog'
import { api, API_BASE } from '../../../api/client'
import { itAddresses } from '../../../test/addressed'
import { answeringApi } from '../../../test/answering-api'
import { AWKWARD_ID, AWKWARD_SEGMENT } from '../../../test/awkward-id'

const AT = `/deployments/${AWKWARD_SEGMENT}`
const ORDER = `/server-orders/${AWKWARD_SEGMENT}`

const verbs = answeringApi(api)
const { get, post, put, patch, delete: del } = verbs

describe('a deployment, asked about by an id whatever it carries', () => {
  it('reads what the page shows of it', async () => {
    get.mockResolvedValue({ data: { signIns: [] } })
    await getAppSignIn(AWKWARD_ID)
    await getDeploymentPods(AWKWARD_ID)
    await getHelmStatus(AWKWARD_ID)
    await getDiagnostics(AWKWARD_ID)
    await getResourcePlan(AWKWARD_ID)
    await getAppOAuthClients(AWKWARD_ID)
    await getInitialLogs({ type: 'app', id: AWKWARD_ID })
    for (const path of [`${AT}/sign-in`, `${AT}/pods`, `${AT}/helm`, `${AT}/diagnostics`, `${AT}/resource-plan`, `${AT}/oauth-clients`, `/logs/app/${AWKWARD_SEGMENT}`]) {
      expect(get).toHaveBeenCalledWith(path)
    }
  })

  it('changes and removes it', async () => {
    await destroyResource(AWKWARD_ID)
    await destroyResource(AWKWARD_ID, { removeModel: true })
    await withdrawAsk(AWKWARD_ID)
    await askAgain(AWKWARD_ID)
    await exposeDeployment(AWKWARD_ID, 'public')
    await unexposeDeployment(AWKWARD_ID, 'local')
    await setDeploymentModules(AWKWARD_ID, ['m'])
    await patchDeploymentConfig(AWKWARD_ID, { a: 1 })
    await setExposurePath(AWKWARD_ID, '/x')
    await setPublicAccess(AWKWARD_ID, 'public')
    await createAppOAuthClient(AWKWARD_ID, 'n')
    await setSignInUpAgain(AWKWARD_ID)
    await revokeAppOAuthClient(AWKWARD_ID, AWKWARD_ID)
    expect(del).toHaveBeenCalledWith(AT)
    expect(del).toHaveBeenCalledWith(AT, { params: { removeModel: 'true' }, data: { removeModel: true } })
    expect(del).toHaveBeenCalledWith(`${AT}/ask`)
    expect(post).toHaveBeenCalledWith(`${AT}/ask`)
    expect(post).toHaveBeenCalledWith(`${AT}/expose`, { mode: 'public' })
    expect(post).toHaveBeenCalledWith(`${AT}/unexpose`, { mode: 'local' })
    expect(patch).toHaveBeenCalledWith(`${AT}/modules`, { modules: ['m'] })
    expect(patch).toHaveBeenCalledWith(`${AT}/config`, { a: 1 })
    expect(patch).toHaveBeenCalledWith(`${AT}/exposure-path`, { path: '/x' })
    expect(put).toHaveBeenCalledWith(`${AT}/public-access`, { access: 'public' })
    expect(post).toHaveBeenCalledWith(`${AT}/oauth-clients`, { name: 'n' })
    expect(post).toHaveBeenCalledWith(`${AT}/sign-in/again`)
    expect(del).toHaveBeenCalledWith(`${AT}/oauth-clients/${AWKWARD_SEGMENT}`)
  })
})

describe('the rest of infrastructure, asked about by a name whatever it carries', () => {
  it('reads the settings of the app type it names', async () => {
    await getAppSchema(AWKWARD_ID)
    expect(get).toHaveBeenCalledWith(`/app-schemas/${AWKWARD_SEGMENT}`)
  })

  it('grants and dismisses the cluster access request it names', async () => {
    await grantAccess(AWKWARD_ID)
    await dismissAccess(AWKWARD_ID)
    expect(post).toHaveBeenCalledWith(`/cluster-access/${AWKWARD_SEGMENT}/grant`)
    expect(post).toHaveBeenCalledWith(`/cluster-access/${AWKWARD_SEGMENT}/dismiss`)
  })

  it('reads the GPUs of the cluster it names, and links to the dashboard it names', async () => {
    await getGpuStatus(AWKWARD_ID)
    expect(get).toHaveBeenCalledWith(`/clusters/${AWKWARD_SEGMENT}/gpu-status`)
    expect(clusterDashboardUrl(AWKWARD_ID, 'graf ana')).toBe(`${API_BASE}/clusters/${AWKWARD_SEGMENT}/proxy/graf%20ana/`)
  })

  it('reads, saves, checks and removes the credentials of the provider it names', async () => {
    await getCredentials(AWKWARD_ID)
    await saveCredentials(AWKWARD_ID, { k: 'v' })
    await deleteCredentials(AWKWARD_ID)
    await validateCredentials(AWKWARD_ID, { k: 'v' })
    await deleteLlmCredentials(AWKWARD_ID)
    expect(get).toHaveBeenCalledWith(`/credentials/${AWKWARD_SEGMENT}`)
    expect(put).toHaveBeenCalledWith(`/credentials/${AWKWARD_SEGMENT}`, { k: 'v' })
    expect(del).toHaveBeenCalledWith(`/credentials/${AWKWARD_SEGMENT}`)
    expect(post).toHaveBeenCalledWith(`/credentials/validate/${AWKWARD_SEGMENT}`, { k: 'v' })
    expect(del).toHaveBeenCalledWith(`/credentials/llm/${AWKWARD_SEGMENT}`)
  })

  it('allows, dismisses and revokes the egress it names', async () => {
    await allowEgress(AWKWARD_ID)
    await dismissEgress(AWKWARD_ID)
    await revokeEgress(AWKWARD_ID)
    expect(post).toHaveBeenCalledWith(`/egress/requests/${AWKWARD_SEGMENT}/allow`)
    expect(post).toHaveBeenCalledWith(`/egress/requests/${AWKWARD_SEGMENT}/dismiss`)
    expect(post).toHaveBeenCalledWith(`/egress/grants/${AWKWARD_SEGMENT}/revoke`)
  })

  it('asks the server catalogue with its filters as query values', async () => {
    const filters = new URLSearchParams({ provider: 'ovh', region: AWKWARD_ID })
    await getVpsCatalog(filters)
    expect(get).toHaveBeenCalledWith('/vps-catalog', { params: filters })
  })
})

describe('clusters, server orders and running work, acted on by an id whatever it carries', () => {
  itAddresses(verbs, [
    { does: 'reads what runs on the cluster it names', call: () => getClusterContents(AWKWARD_ID), verb: 'get', sent: [`/infrastructure/clusters/${AWKWARD_SEGMENT}`], answer: { apps: [] }, gives: { apps: [] } },
    { does: 'cancels the running work it names', call: () => cancelRunning(AWKWARD_ID), verb: 'post', sent: [`/running/${AWKWARD_SEGMENT}/cancel`, {}], gives: undefined },
    { does: 'reads the server order it names', call: () => getServerOrder(AWKWARD_ID), verb: 'get', sent: [ORDER], answer: { id: AWKWARD_ID }, gives: { id: AWKWARD_ID } },
    { does: 'buys the server of the order it names at the total the person confirmed', call: () => buyServer(AWKWARD_ID, 42), verb: 'post', sent: [`${ORDER}/buy`, { confirmedTotal: 42 }], answer: { id: AWKWARD_ID }, gives: { id: AWKWARD_ID } },
    { does: 'cancels the server order it names', call: () => cancelServerOrder(AWKWARD_ID), verb: 'delete', sent: [ORDER], answer: { id: AWKWARD_ID }, gives: { id: AWKWARD_ID } },
    { does: 'reveals the setup code of the order it names', call: () => revealSetupCode(AWKWARD_ID), verb: 'post', sent: [`${ORDER}/setup-code`, {}], answer: { setupCode: 'S-1' }, gives: 'S-1' },
    { does: 'reveals the SSH key of the order it names', call: () => revealSshKey(AWKWARD_ID), verb: 'post', sent: [`${ORDER}/ssh-key`, {}], answer: { privateKey: 'k', host: 'h' }, gives: { privateKey: 'k', host: 'h' } },
    { does: 'reads the workflow it names', call: () => getWorkflow(AWKWARD_ID), verb: 'get', sent: [`/temporal/workflows/${AWKWARD_SEGMENT}`], answer: { workflow: { id: AWKWARD_ID } }, gives: { id: AWKWARD_ID } },
    { does: 'says a workflow Temporal no longer knows is none', call: () => getWorkflow(AWKWARD_ID), verb: 'get', sent: [`/temporal/workflows/${AWKWARD_SEGMENT}`], answer: {}, gives: null },
    { does: 'cancels the workflow it names', call: () => cancelWorkflow(AWKWARD_ID), verb: 'post', sent: [`/temporal/workflows/${AWKWARD_SEGMENT}/cancel`, {}], gives: undefined },
  ])
})
