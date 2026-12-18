import { beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import { createElement } from 'react'
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { AxiosError } from 'axios'
import { Server } from 'socket.io'
import { api } from '../../../api/client'
import { DEBOUNCE_MS } from '../../../shared/lib/use-debounce'
import AppDeployWizard from '../components/AppDeployWizard'
import type { Cluster } from '../types/cluster'
import { type CatalogueEntry, type DeployPlan, deployApp, listAppCatalogue, listDeployments, planDeploy } from './deployments'
import { http, interceptHttp, passthrough } from '@koala/engine-core/testing/http'
import { huggingFaceServing, LLAMA_3_2_3B_INSTRUCT, QWEN3_8_27B_MXFP4, servedAs } from '../../../../../backend/src/infrastructure/testing/hugging-face-models'
import { MINICPM5_2B, QWEN_IMAGE_2_1, radianceModelsServing } from '../../../../../backend/src/infrastructure/testing/rad-files'
import type { DeployPlan as BackendPlan } from '../../../../../backend/src/infrastructure/services/AppDeploy'
import { getAppSchema, type AppSettingsSchema } from './app-schemas'
import { EMPTY_WIZARD_DATA } from '../lib/wizard-defaults'
import { deployPayloadOf } from '../lib/deploy-payload'
import { startBackend } from '../../../test/backend/site'
import { DATA_KEY } from '../../../test/backend/machines'
import { outsideThisTier, recordedTemporal } from '../../../test/backend/outside'
import type { Wire } from '../../../test/backend/wire'
import { deploymentsRouter } from '../../../../../backend/src/infrastructure/routes/deployments'
import { appSchemasRouter } from '../../../../../backend/src/infrastructure/routes/app-schemas'
import { AppService } from '../../../../../backend/src/infrastructure/services/AppService'
import { ClusterService } from '../../../../../backend/src/infrastructure/services/ClusterService'
import { BuilderService } from '../../../../../backend/src/infrastructure/services/BuilderService'
import { TemporalBridge } from '../../../../../backend/src/infrastructure/services/TemporalBridge'
import type { InfrastructureService } from '../../../../../backend/src/infrastructure/services/InfrastructureService'
import type { AppExposureService } from '../../../../../backend/src/infrastructure/services/AppExposureService'
import type { StoredAppSpec } from '../../../../../backend/src/infrastructure/lib/app-spec'
import type { AppSettingsSchema as BackendSchema } from '../../../../../backend/src/infrastructure/lib/app-settings-schema'
import { anyOf, containing, objectWith } from '../../../../../backend/src/platform/lib/test-matchers'
import { testClusterAccess } from '../../../../../backend/src/infrastructure/testing/cluster-access'
import { testDataDir } from '../../../../../backend/src/platform/testing/data-dir'
import { toolCallParsersOn } from '../../../test/backend/tool-calling'

const temporal = recordedTemporal()
const huggingFace = interceptHttp()
beforeEach(() => {
  huggingFace.use(...huggingFaceServing(
    servedAs(QWEN3_8_27B_MXFP4, EMPTY_WIZARD_DATA.tabbyModel),
    servedAs(LLAMA_3_2_3B_INSTRUCT, 'Qwen/Qwen2.5-0.5B-Instruct'),
    servedAs(LLAMA_3_2_3B_INSTRUCT, 'someone/their-own-model'),
  ), ...radianceModelsServing([MINICPM5_2B, QWEN_IMAGE_2_1]), http.all(/^http:\/\/127\.0\.0\.1:\d+\//, () => passthrough()))
})

const backend = await startBackend(async (site) => {
  const { api, db } = site
  const { parsers } = await toolCallParsersOn(site, {
    [EMPTY_WIZARD_DATA.tabbyModel]: { fixture: 'Qwen/Qwen3.6-27B' },
    'Qwen/Qwen2.5-0.5B-Instruct': { fixture: 'Qwen/Qwen2.5-0.5B-Instruct', as: 'tokenizer_config.json' },
    'someone/their-own-model': { template: '{% for message in messages %}{{ message.content }}{% endfor %}' },
  })
  const host = outsideThisTier<InfrastructureService>('the host\'s kubectl and helm')
  const clusters = new ClusterService(db, testClusterAccess(db, { dataKey: DATA_KEY }))
  const apps = new AppService(db, host, clusters, new BuilderService(db, host))
  const bridge = new TemporalBridge(db, testDataDir(), undefined, DATA_KEY, clusters, { connect: async () => temporal.client, toolCalling: parsers })
  await bridge.start()
  api.use('/deployments', deploymentsRouter({
    appService: apps,
    clusterService: clusters,
    appExposureService: outsideThisTier<AppExposureService>('app exposure'),
    temporalBridge: bridge,
    toolCalling: parsers,
    db,
    io: new Server(),
  }))
  api.use('/app-schemas', appSchemasRouter())
})

const owner = await backend.signIn()
const GPU_MACHINE = { id: 'machine-gpu-desk', name: 'gpu-desk', status: 'stopped' as const, ownerId: owner.id, machineId: 'gpu-desk', capacity: { cpuCores: 16, ramGb: 64 }, gpus: [{ vendor: 'nvidia' as const, model: 'NVIDIA GeForce RTX 3090', memoryMiB: 24576, resource: 'nvidia.com/gpu', count: 2, runtime: true }], gpuProblems: [] }
await backend.db.infrastructure.saveCluster(GPU_MACHINE)
await backend.db.infrastructure.saveCluster({ ...GPU_MACHINE, id: 'machine-laptop', name: 'laptop', machineId: 'laptop', capacity: { cpuCores: 8, ramGb: 32 }, gpus: [], gpuProblems: [] })
await backend.db.infrastructure.saveCluster({ ...GPU_MACHINE, id: 'machine-not-mine', name: 'not-mine', machineId: 'not-mine', ownerId: 'someone-else' })
const AMD_MACHINE = { ...GPU_MACHINE, id: 'machine-amd-desk', name: 'amd-desk', machineId: 'amd-desk', gpus: [{ vendor: 'amd' as const, model: 'AMD Radeon AI PRO R9700', memoryMiB: 32624, resource: 'amd.com/gpu-ai-pro-r9700', count: 1, runtime: true }] }
await backend.db.infrastructure.saveCluster(AMD_MACHINE)

const tabbyFromTheWizard = (clusterId: string) => deployPayloadOf({ ...EMPTY_WIZARD_DATA, name: 'qwen', clusterId, appType: 'tabbyapi' })

interface DeployAccepted { message: string; deploymentName: string; id: string; workflowId: string; state: string }

expectTypeOf<Wire<StoredAppSpec & { deploysFromSpec: boolean }>>().toExtend<CatalogueEntry>()
expectTypeOf<Wire<BackendSchema>>().toExtend<AppSettingsSchema>()
expectTypeOf<Wire<BackendPlan>>().toExtend<DeployPlan>()

describe('the plan the wizard shows before deploying a model', () => {
  it('gives the largest context that fits on the machine\'s GPUs, with why', async () => {
    expect(await planDeploy(tabbyFromTheWizard(GPU_MACHINE.id))).toMatchObject({
      context: { fits: true, maxContext: 262144, reason: 'The model\'s own maximum, 256k tokens of context, fits: on 2 × NVIDIA GeForce RTX 3090 with 24.0 GiB each, 18.4 GiB of weights and the 3.0 GiB TabbyAPI keeps for itself leave 26.6 GiB for its 8-bit cache, 32 KiB a token, room for 849k.' },
      toolParser: { parser: 'qwen3_coder', source: 'template', sourceLabel: 'from its chat template' },
    })
    expect(temporal.started).toEqual([])
  })

  it('says why a machine cannot take it, in the words the deploy would refuse with', async () => {
    expect(await planDeploy(tabbyFromTheWizard('machine-laptop'))).toEqual({ context: { fits: false, reason: containing('This app asks for 2 NVIDIA GPUs, and laptop shows none') } })
  })

  it('plans nothing on a cluster that is someone else\'s', async () => {
    await expect(planDeploy(tabbyFromTheWizard('machine-not-mine'))).rejects.toMatchObject({ response: { status: 404, data: { error: 'Cluster not found' } } })
  })
})

describe('the plan the wizard asks for while the person fills in the model', () => {
  it('asks only for the model the person typed, once they stop typing, so no plan is refused on the way', async () => {
    const amdDesk: Cluster = { id: AMD_MACHINE.id, name: AMD_MACHINE.name, machineId: AMD_MACHINE.machineId, status: 'healthy', gpus: [{ vendor: 'amd', model: 'AMD Radeon AI PRO R9700', memoryMiB: 32624, count: 1, runtime: true }] }
    const refused: string[] = []
    const plans = (url: string | undefined) => url === '/deployments/plan'
    const watching = api.interceptors.response.use(
      (answer) => answer,
      (failure: AxiosError) => {
        if (plans(failure.config?.url)) refused.push(`${failure.response?.status ?? 'no answer'} ${JSON.stringify(failure.response?.data)}`)
        throw failure
      },
    )
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
    try {
      render(createElement(QueryClientProvider, { client: new QueryClient({ defaultOptions: { queries: { retry: false } } }) }, createElement(AppDeployWizard, { clusters: [amdDesk], deployments: [], onClose: () => undefined, onDeploy: () => undefined })))
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      const appType = await screen.findByLabelText(/application type/i)
      await within(appType).findByRole('option', { name: /vllm/i })
      await user.selectOptions(appType, 'vllm')
      await user.selectOptions(screen.getByLabelText(/target cluster/i), AMD_MACHINE.id)
      for (let step = 0; step < 3; step++) await user.click(screen.getByRole('button', { name: /^Next/ }))
      await user.type(screen.getByLabelText(/^HuggingFace Model ID/), 'Qwen/Qwen2.5-0.5B-Instruct')
      await act(async () => { await vi.advanceTimersByTimeAsync(DEBOUNCE_MS) })
      expect(await screen.findByText('Context: up to 131072 tokens, planned for this machine')).toBeTruthy()
      expect(refused).toEqual([])
    } finally {
      vi.useRealTimers()
      api.interceptors.response.eject(watching)
    }
  })
})

describe('deploying an app, as the deploy wizard asks for it', () => {
  it('reads the catalogue with TabbyAPI and vLLM in it, each saying whether it deploys from its spec', async () => {
    const catalogue = await listAppCatalogue()
    const byId = new Map(catalogue.map((entry) => [entry.id, entry]))
    expect(byId.get('tabbyapi')).toMatchObject({ id: 'tabbyapi', deploysFromSpec: false })
    expect(byId.get('vllm')).toMatchObject({ id: 'vllm', deploysFromSpec: false })
    expect(catalogue.every((entry) => typeof entry.deploysFromSpec === 'boolean')).toBe(true)
  })

  it('reads a game server\'s settings schema, and is told when an app has none', async () => {
    const schema = await getAppSchema('palworld')
    expect(schema.appType).toBe('palworld')
    expect(schema.settings.length).toBeGreaterThan(0)
    expect(schema.categories.length).toBeGreaterThan(0)
    await expect(getAppSchema('tabbyapi')).rejects.toMatchObject({ response: { status: 404, data: { error: 'No settings schema for app type "tabbyapi"' } } })
  })

  it('accepts the wizard\'s TabbyAPI request for a GPU machine, and starts the deploy workflow with what the wizard asked', async () => {
    const accepted = await deployApp<DeployAccepted>(tabbyFromTheWizard(GPU_MACHINE.id))
    expect(accepted).toMatchObject({ message: 'Deployment started', deploymentName: 'qwen', state: 'running' })
    expect(accepted.id).toEqual(anyOf(String))
    const [started] = temporal.started
    expect(started?.options.workflowId).toBe(accepted.workflowId)
    expect(started?.options.args?.[0]).toMatchObject({ name: 'qwen', clusterId: GPU_MACHINE.id, appType: 'tabbyapi', strategy: 'native', tabbyModel: EMPTY_WIZARD_DATA.tabbyModel, tabbyGpuCount: 2, tabbyMaxSeqLen: 262144, tabbyCacheMode: 'Q8', tabbyToolFormat: 'qwen3_coder' })
  })

  it('lists the app it started as deploying', async () => {
    const listed = await listDeployments()
    expect(listed).toEqual([objectWith({ name: 'qwen', appType: 'tabbyapi', clusterId: GPU_MACHINE.id, status: 'deploying' })])
  })

  it('refuses a request for more GPUs than the machine shows, in words the wizard shows', async () => {
    await expect(deployApp(tabbyFromTheWizard('machine-laptop'))).rejects.toMatchObject({ response: { status: 400, data: { error: containing('This app asks for 2 NVIDIA GPUs, and laptop shows none') } } })
  })

  it('refuses a context the person typed above what fits, in words the wizard shows', async () => {
    await expect(deployApp({ ...tabbyFromTheWizard(GPU_MACHINE.id), name: 'long', tabbyMaxSeqLen: 300000 })).rejects.toMatchObject({ response: { status: 400, data: { error: containing('You asked for 300000 tokens of context, and at most 262144 fit.') } } })
  })

  it('answers 404 for a cluster that is someone else\'s or does not exist', async () => {
    await expect(deployApp(tabbyFromTheWizard('machine-not-mine'))).rejects.toMatchObject({ response: { status: 404, data: { error: 'Cluster not found' } } })
    await expect(deployApp(tabbyFromTheWizard('nowhere'))).rejects.toMatchObject({ response: { status: 404, data: { error: 'Cluster not found' } } })
  })

  it('refuses an app Koala makes from a project, and a model cache that is not a folder name', async () => {
    await expect(deployApp({ ...tabbyFromTheWizard(GPU_MACHINE.id), appType: 'gitapp' })).rejects.toMatchObject({ response: { status: 400, data: { error: 'a gitapp app is made by Koala from its project, never deployed by hand' } } })
    await expect(deployApp({ ...tabbyFromTheWizard(GPU_MACHINE.id), tabbyCachePvc: '../etc' })).rejects.toMatchObject({ response: { status: 400 } })
    expect(temporal.started).toHaveLength(1)
  })
})

describe('deploying vLLM with the wizard\'s defaults', () => {
  const vllmFromTheWizard = (model: string) => deployPayloadOf({ ...EMPTY_WIZARD_DATA, name: `vllm-${model.length}`, clusterId: GPU_MACHINE.id, appType: 'vllm', vllmModel: model })

  it('serves tool calling with the parser the backend takes for the model, so a Koala chat can run on it', async () => {
    const accepted = await deployApp<DeployAccepted>(vllmFromTheWizard('Qwen/Qwen2.5-0.5B-Instruct'))
    const started = temporal.started.find((run) => run.options.workflowId === accepted.workflowId)
    expect(started?.options.args?.[0]).toMatchObject({ appType: 'vllm', vllmModel: 'Qwen/Qwen2.5-0.5B-Instruct', vllmToolCallingEnabled: true, vllmToolCallParser: 'hermes' })
  })

  it('is refused, in words the wizard shows, when tool calling is on and no parser is known for the model', async () => {
    await expect(deployApp({ ...vllmFromTheWizard('someone/their-own-model'), vllmToolCallParser: undefined })).rejects.toMatchObject({ response: { status: 400, data: { error: 'someone/their-own-model\'s chat template has no tool call format Koala knows: pick a parser, or turn tool calling off' } } })
  })
})

describe('deploying a StillDeadcode .rad model on Radiance, as the wizard sends it', () => {
  const radianceFromTheWizard = (radianceModel: string, radianceFile: string) => deployPayloadOf({ ...EMPTY_WIZARD_DATA, appType: 'radiance', strategy: 'native', name: `rad-${radianceFile.length}`, clusterId: AMD_MACHINE.id, radianceModel, radianceFile, radianceGpuCount: '1' })

  it('plans a chat model\'s context from its .rad header and deploys that one file with it, asked nothing more', async () => {
    const asked = radianceFromTheWizard(MINICPM5_2B.repo, 'minicpm5-2b-iq8r.rad')
    expect(await planDeploy(asked)).toMatchObject({ context: { fits: true, maxContext: 131072 } })
    const accepted = await deployApp<DeployAccepted>(asked)
    const started = temporal.started.find((run) => run.options.workflowId === accepted.workflowId)
    expect(started?.options.args?.[0]).toMatchObject({ appType: 'radiance', radianceModel: MINICPM5_2B.repo, radianceFile: 'minicpm5-2b-iq8r.rad', radianceMaxModelLen: 131072, gpuResource: 'amd.com/gpu-ai-pro-r9700' })
    expect(await listDeployments()).toContainEqual(objectWith({ name: asked.name, radianceFile: 'minicpm5-2b-iq8r.rad', radiancePipeline: 'text-generation' }))
  })

  it('plans a model that does not chat as fitting its GPUs, with no context', async () => {
    expect(await planDeploy(radianceFromTheWizard(QWEN_IMAGE_2_1.repo, 'qwen-image-2.1-fp8.rad'))).toMatchObject({ context: { fits: true, noContext: true } })
  })
})
