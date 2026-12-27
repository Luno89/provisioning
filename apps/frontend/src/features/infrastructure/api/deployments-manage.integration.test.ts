import { describe, expect, expectTypeOf, it } from 'vitest'
import { type AppSignIn, destroyResource, exposeDeployment, getAppSignIn, patchDeploymentConfig, setDeploymentModules, setExposurePath, unexposeDeployment } from './deployments'
import { startBackend } from '../../../test/backend/site'
import { configInputsOf } from '../lib/app-config-inputs'
import { pickToolCallParser } from '../../models/api'
import { toolCallParsersOn } from '../../../test/backend/tool-calling'
import { toolCallParsersRouter } from '../../../../../backend/src/models/routes/tool-call-parsers'
import { infrastructureOf, type Infrastructure } from '../../../test/backend/infrastructure'
import { outsideThisTier } from '../../../test/backend/outside'
import type { Wire } from '../../../test/backend/wire'
import { deploymentsRouter } from '../../../../../backend/src/infrastructure/routes/deployments'
import type { AppExposureService } from '../../../../../backend/src/infrastructure/services/AppExposureService'
import type { AppSignIn as BackendAppSignIn } from '../../../../../backend/src/infrastructure/lib/app-sign-in'
import type { DeploymentMetadata } from '../../../../../backend/src/platform/lib/types'

let infra: Infrastructure | undefined

const backend = await startBackend(async (site) => {
  const { parsers } = await toolCallParsersOn(site, {
    'meta-llama/Llama-3.2-3B-Instruct': { fixture: 'meta-llama/Llama-3.2-3B-Instruct' },
    'someone/their-own-model': { template: '{% for message in messages %}{{ message.content }}{% endfor %}' },
  })
  infra = await infrastructureOf(site, undefined, undefined, parsers)
  site.api.use('/tool-call-parsers', toolCallParsersRouter({ parsers }))
  site.api.use('/deployments', deploymentsRouter({
    appService: infra.apps,
    clusterService: infra.clusters,
    appExposureService: outsideThisTier<AppExposureService>('app exposure, which writes the edge\'s routes'),
    temporalBridge: infra.bridge,
    toolCalling: parsers,
    db: site.db,
    io: infra.io,
  }))
})

const owner = await backend.signIn()
await backend.db.infrastructure.saveCluster({ id: 'machine-desk', name: 'desk', status: 'stopped', ownerId: owner.id, machineId: 'desk', gpus: [{ vendor: 'nvidia', model: 'RTX 3090', memoryMiB: 24576, resource: 'nvidia.com/gpu', count: 2, runtime: true }] })
const app = (id: string, over: Partial<DeploymentMetadata>): DeploymentMetadata => ({ id, name: id, namespace: `${id}-abcdef`, clusterId: 'machine-desk', strategy: 'native', status: 'running', modules: [], storage: {}, ownerId: owner.id, deploymentId: `${id}-stack`, ...over } as DeploymentMetadata)
await backend.db.infrastructure.saveDeployment(app('hermes', { appType: 'hermes', hermesDashboardPassword: 'a-made-password' }))
await backend.db.infrastructure.saveDeployment(app('qwen', { appType: 'tabbyapi', tabbyModel: 'turboderp/Qwen3-exl3', tabbyGpuCount: 1 }))
await backend.db.infrastructure.saveDeployment(app('pals', { appType: 'palworld' }))
await backend.db.infrastructure.saveDeployment(app('llama', { appType: 'vllm', vllmModel: 'meta-llama/Llama-3.2-3B-Instruct', vllmGpuCount: 1, vllmGpuVendor: 'nvidia' }))
await backend.db.infrastructure.saveDeployment(app('theirs', { appType: 'hermes', ownerId: 'someone-else' }))

expectTypeOf<Wire<BackendAppSignIn>>().toExtend<AppSignIn>()

describe('an app\'s page, as it asks the backend', () => {
  it('shows the sign-in Koala made for the app to its owner only', async () => {
    expect(await getAppSignIn('hermes')).toEqual([{ describe: 'The Hermes dashboard', login: 'admin', password: 'a-made-password' }])
    expect(await getAppSignIn('qwen')).toEqual([])
    await expect(getAppSignIn('theirs')).rejects.toMatchObject({ response: { status: 404, data: { error: 'Deployment not found' } } })
  })

  it('saves the TabbyAPI settings the page sends and starts re-applying the app', async () => {
    await expect(patchDeploymentConfig('qwen', { storage: { models: '200Gi' }, tabbyGpuCount: 2 })).rejects.toMatchObject({ response: { status: 400, data: { error: 'qwen keeps no volume models; Koala resizes none of its volumes' } } })
    await patchDeploymentConfig('qwen', { storage: {}, tabbyModel: 'turboderp/Qwen3-exl3', tabbyRevision: '4.0bpw', tabbyGpuCount: 2, tabbyImageTag: 'latest', tabbyCacheMode: 'Q8', tabbyMaxSeqLen: 65536, tabbyReasoning: true, tabbyToolFormat: 'qwen3_coder', tabbyInlineModelLoading: false, tabbyDisableAuth: true, tabbyMemoryLimit: '', tabbyShmSize: '', tabbyCpuLimit: '10', tabbyExtraEnv: '' })
    expect(infra!.temporal.started.at(-1)?.options.args?.[0]).toMatchObject({ name: 'qwen', appType: 'tabbyapi', tabbyRevision: '4.0bpw', tabbyGpuCount: 2, tabbyMaxSeqLen: 65536, storage: {} })
  })

  it('turns vLLM\'s tool calling on with the parser the page shows, chosen from the model\'s chat template, and refuses a template with no format Koala knows, as a deploy would', async () => {
    const page = configInputsOf({ id: 'llama', name: 'llama', appType: 'vllm', clusterId: 'machine-desk', status: 'running', vllmModel: 'meta-llama/Llama-3.2-3B-Instruct' })
    expect(await pickToolCallParser(page.vllmModel)).toMatchObject({ parser: 'llama3_json', source: 'template', sourceLabel: 'from its chat template' })
    await patchDeploymentConfig('llama', { vllmToolCallingEnabled: true, vllmToolCallParser: page.vllmToolCallParser })
    expect(infra!.temporal.started.at(-1)?.options.args?.[0]).toMatchObject({ name: 'llama', appType: 'vllm', vllmToolCallingEnabled: true, vllmToolCallParser: 'llama3_json' })
    expect(await pickToolCallParser('someone/their-own-model')).toMatchObject({ source: 'ask', problem: 'someone/their-own-model\'s chat template has no tool call format Koala knows: pick a parser, or turn tool calling off' })
    await expect(patchDeploymentConfig('llama', { vllmModel: 'someone/their-own-model', vllmToolCallingEnabled: true, vllmToolCallParser: '' })).rejects.toMatchObject({ response: { status: 400, data: { error: 'someone/their-own-model\'s chat template has no tool call format Koala knows: pick a parser, or turn tool calling off' } } })
  })

  it('refuses more GPUs than the machine reports, and none at all, as a deploy would', async () => {
    await expect(patchDeploymentConfig('qwen', { tabbyGpuCount: 3 })).rejects.toMatchObject({ response: { status: 400, data: { error: 'This app asks for 3 NVIDIA GPUs, and desk has 2 NVIDIA GPUs. Ask for 2 or fewer.' } } })
    await expect(patchDeploymentConfig('qwen', { tabbyGpuCount: 0 })).rejects.toMatchObject({ response: { status: 400, data: { error: 'Say how many GPUs TabbyAPI uses: 1 or more. Koala runs no model on CPU.' } } })
  })

  it('refuses settings of the wrong kind, saying which', async () => {
    await expect(patchDeploymentConfig('qwen', { tabbyGpuCount: 'two' })).rejects.toMatchObject({ response: { status: 400, data: { error: 'tabbyGpuCount must be a number' } } })
    await expect(patchDeploymentConfig('qwen', { appSettings: { PLAYERS: '8' } })).rejects.toMatchObject({ response: { status: 400, data: { error: 'App type "tabbyapi" has no settings schema' } } })
  })

  it('refuses a game server\'s settings it cannot take, listing what was wrong', async () => {
    await expect(patchDeploymentConfig('pals', { appSettings: { PLAYERS: 'lots' } })).rejects.toMatchObject({ response: { status: 400, data: { error: 'Invalid settings' } } })
  })

  it('refuses to expose a game server, which has no web page', async () => {
    await expect(exposeDeployment('pals', 'public')).rejects.toMatchObject({ response: { status: 400 } })
  })

  it('refuses to change modules that are not a list of names', async () => {
    await expect(setDeploymentModules('qwen', [1 as unknown as string])).rejects.toMatchObject({ response: { status: 400, data: { error: 'modules must be a list of module names' } } })
  })

  it('starts destroying an app that runs and answers 202, recording removeModel when requested', async () => {
    await destroyResource('hermes')
    expect(infra!.temporal.started.at(-1)?.options.args?.[0]).toMatchObject({ name: 'hermes' })
    const hermes = (await backend.db.infrastructure.getDeployments()).find((dep) => dep.id === 'hermes')
    expect(hermes?.status).toBe('destroying')
    expect(hermes?.followedFor).not.toHaveProperty('removeModel')

    const { temporalWorkflowId: _wf, followedFor: _ff, asked: _ask, ...base } = (await backend.db.infrastructure.getDeployments()).find((dep) => dep.id === 'qwen')!
    await backend.db.infrastructure.saveDeployment({ ...base, id: 'qwen-rm', name: 'qwen-rm', status: 'running' })
    await destroyResource('qwen-rm', { removeModel: true })
    const qwen = (await backend.db.infrastructure.getDeployments()).find((dep) => dep.id === 'qwen-rm')
    expect(qwen?.status).toBe('destroying')
    expect(qwen?.followedFor).toMatchObject({ action: 'app-destroy', removeModel: true })
  })

  it('answers 404 for every change to someone else\'s app', async () => {
    const missing = { response: { status: 404, data: { error: 'Deployment not found' } } }
    await expect(destroyResource('theirs')).rejects.toMatchObject(missing)
    await expect(exposeDeployment('theirs', 'local')).rejects.toMatchObject(missing)
    await expect(unexposeDeployment('theirs', 'public')).rejects.toMatchObject(missing)
    await expect(setExposurePath('theirs', '/')).rejects.toMatchObject(missing)
    await expect(patchDeploymentConfig('theirs', {})).rejects.toMatchObject(missing)
  })
})
