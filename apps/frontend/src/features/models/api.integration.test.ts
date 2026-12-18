import { describe, expect, expectTypeOf, it } from 'vitest'
import { getModelRateLimiterSnapshot, type ModelRateLimitBucketSnapshot } from '@koala/agent-engine'
import type { HfModelSearchResult, RadianceModelFound, RadFile as BackendRadFile } from '../../../../backend/src/infrastructure/lib/huggingface'
import { type ModelProvider, type ModelSearchResult, type ModelTraffic, type RadFile,type ToolCallParserChoice, type ToolCallParserPick, getDefaultModel, getModelTraffic, listModels, listToolCallParsers, pickToolCallParser, setDefaultModel, setGlobalModelOverride } from './api'
import { toolCallParsersOn } from '../../test/backend/tool-calling'
import { toolCallParsersRouter } from '../../../../backend/src/models/routes/tool-call-parsers'
import type { ParserPick } from '../../../../backend/src/models/lib/tool-call-parsers'
import { encryptValue } from '../../../../backend/src/platform/lib/crypto'
import { startBackend } from '../../test/backend/site'
import { machinesOf, DATA_KEY, type Machines } from '../../test/backend/machines'
import type { Wire } from '../../test/backend/wire'
import { modelsRouter } from '../../../../backend/src/models/routes/models'
import { ModelService } from '../../../../backend/src/models/services/ModelService'
import { CredentialService } from '../../../../backend/src/infrastructure/services/CredentialService'
import type { ModelProvider as BackendModelProvider } from '../../../../backend/src/models/lib/model-registry'
import type { AppService } from '../../../../backend/src/infrastructure/services/AppService'

let side: Machines | undefined

let standIn: Awaited<ReturnType<typeof toolCallParsersOn>>['huggingFace'] | undefined

const backend = await startBackend(async (site) => {
  const { parsers, huggingFace } = await toolCallParsersOn(site, {
    'Qwen/Qwen3.6-27B': { fixture: 'Qwen/Qwen3.6-27B', revision: 'rev-qwen-1' },
    'meta-llama/Llama-3.2-3B-Instruct': { fixture: 'meta-llama/Llama-3.2-3B-Instruct', needsToken: 'hf_saved', revision: 'rev-llama-1' },
    'someone/busy': { answers: 503 },
  })
  standIn = huggingFace
  site.api.use('/tool-call-parsers', toolCallParsersRouter({ parsers }))
  side = await machinesOf(site)
  const deployments = { getAll: async (owner: string) => (await site.db.infrastructure.getDeployments()).filter((deployment) => deployment.ownerId === owner) } as unknown as AppService
  const unreached = {} as never
  site.api.use('/models', modelsRouter({
    modelService: new ModelService(site.db, deployments, unreached, unreached, { read: async () => undefined }, DATA_KEY),
    db: site.db,
    credentialService: new CredentialService(site.db, DATA_KEY),
    machines: side.machines,
    rateLimits: getModelRateLimiterSnapshot,
  }))
})

const owner = await backend.signIn()
await backend.db.models.saveModelEndpoint({ id: 'tabby-qwen', ownerId: owner.id, name: 'Qwen on TabbyAPI', baseUrl: 'http://100.64.0.5:5000/v1', model: 'qwen3-32b', isMesh: true, contextTokens: 32768, createdAt: new Date().toISOString() })

expectTypeOf<Wire<BackendModelProvider>>().toExtend<ModelProvider>()
expectTypeOf<Wire<ModelRateLimitBucketSnapshot>>().toExtend<ModelTraffic>()
expectTypeOf<Wire<ParserPick>>().toExtend<ToolCallParserPick>()
expectTypeOf<Wire<BackendRadFile>>().toExtend<RadFile>()
expectTypeOf<Wire<HfModelSearchResult>>().toExtend<ModelSearchResult>()
expectTypeOf<Wire<RadianceModelFound>>().toExtend<ModelSearchResult>()

describe('the tool call parsers the deploy wizard and an app\'s settings show, against the real routes', () => {
  it('lists every parser Koala seeded for the target server image, each with its label', async () => {
    const listed: ToolCallParserChoice[] = await listToolCallParsers()
    expect(listed).toHaveLength(54)
    expect(listed).toContainEqual({ parser: 'qwen3_coder', label: 'Qwen 3.5, 3.6' })
    const tabby = await listToolCallParsers({ appType: 'tabbyapi' })
    expect(tabby.map((entry) => entry.parser)).toEqual(['mistral', 'mistral_old', 'qwen3_coder', 'gemma4', 'glm4_5', 'minimax_m2', 'harmony'])
  })

  it('chooses the parser from the chat template of the model typed, caches it in Mongo, refreshes on Look again, and reads a gated one with the token typed', async () => {
    const first = await pickToolCallParser('Qwen/Qwen3.6-27B')
    expect(first).toMatchObject({ parser: 'qwen3_coder', source: 'template', sourceLabel: 'from its chat template', hfRevision: 'rev-qwen-1', cached: false })
    const cached = await pickToolCallParser('Qwen/Qwen3.6-27B')
    expect(cached).toMatchObject({ parser: 'qwen3_coder', source: 'template', sourceLabel: 'from its chat template', hfRevision: 'rev-qwen-1', cached: true })

    standIn!.set('Qwen/Qwen3.6-27B', { fixture: 'Qwen/Qwen3.6-27B', card: 'Use `--tool-call-parser hermes` when serving.', revision: 'rev-qwen-2' })
    const refreshed = await pickToolCallParser('Qwen/Qwen3.6-27B', undefined, undefined, true)
    expect(refreshed).toMatchObject({ parser: 'hermes', source: 'card', sourceLabel: 'from the model\'s card', hfRevision: 'rev-qwen-2', cached: false })

    expect(await pickToolCallParser('meta-llama/Llama-3.2-3B-Instruct', 'hf_saved')).toMatchObject({
      parser: 'llama3_json',
      source: 'template',
      sourceLabel: 'from its chat template',
      hfRevision: 'rev-llama-1',
    })
  })

  it('reads a gated model with the person\'s saved token when none is typed', async () => {
    await backend.db.accounts.saveUser({ ...(await backend.db.accounts.getUserById(owner.id))!, credentials: { huggingface: { hfToken: encryptValue('hf_saved', DATA_KEY) } } })
    expect(await pickToolCallParser('meta-llama/Llama-3.2-3B-Instruct')).toMatchObject({
      parser: 'llama3_json',
      source: 'template',
      sourceLabel: 'from its chat template',
      hfRevision: 'rev-llama-1',
    })
  })

  it('says why when Hugging Face does not answer', async () => {
    await expect(pickToolCallParser('someone/busy')).rejects.toMatchObject({ response: { status: 502, data: { error: 'Hugging Face did not answer for someone/busy: it answered 503' } } })
  })
})

describe('the models the browser lists and the account default, against the real models routes', () => {
  it('lists the person\'s own endpoint with what the model picker shows', async () => {
    expect(await listModels()).toEqual([{ id: 'tabby-qwen', name: 'Qwen on TabbyAPI', source: 'endpoint', sourceLabel: 'Custom', model: 'qwen3-32b', baseUrl: 'http://100.64.0.5:5000/v1', isMesh: true, contextTokens: 32768 }])
  })

  it('starts with no default and the override off', async () => {
    expect(await getDefaultModel()).toEqual({ defaultModelId: null, globalModelOverride: false })
  })

  it('makes one of the person\'s models the default, and reads it back', async () => {
    expect(await setDefaultModel('tabby-qwen')).toBe('tabby-qwen')
    expect(await getDefaultModel()).toEqual({ defaultModelId: 'tabby-qwen', globalModelOverride: false })
  })

  it('refuses a model the person does not have as not found', async () => {
    await expect(setDefaultModel('someone-elses')).rejects.toMatchObject({ response: { status: 404, data: { error: 'Model not found' } } })
    expect((await getDefaultModel()).defaultModelId).toBe('tabby-qwen')
  })

  it('refuses an agent on a machine that is not connected, in the words the page shows', async () => {
    const deviceId = await side!.join('desk', (await side!.accounts.createJoinCode(owner.id)).code)
    await side!.agents(deviceId, [{ id: 'claude-code', title: 'Claude Code', state: 'ready', source: 'found' }])
    await expect(setDefaultModel(`machine:${deviceId}:claude-code`)).rejects.toMatchObject({ response: { status: 400, data: { error: 'desk is not connected, so Claude Code cannot answer' } } })
    await expect(setDefaultModel(`machine:${deviceId}:gemini`)).rejects.toMatchObject({ response: { status: 400, data: { error: 'desk has no agent called gemini' } } })
  })

  it('takes a ready agent on a connected machine as the default', async () => {
    const [device] = await backend.db.machines.getLocalAgentDevices()
    await side!.connect(device!.id)
    expect(await setDefaultModel(`machine:${device!.id}:claude-code`)).toBe(`machine:${device!.id}:claude-code`)
    expect((await getDefaultModel()).defaultModelId).toBe(`machine:${device!.id}:claude-code`)
  })

  it('refuses a machine that is not the person\'s as no longer theirs', async () => {
    await expect(setDefaultModel('machine:gone:claude-code')).rejects.toMatchObject({ response: { status: 400, data: { error: 'that machine is not one of yours any more; pick another on My Machines or in the model list' } } })
  })

  it('clears the default with null', async () => {
    expect(await setDefaultModel(null)).toBeNull()
    expect((await getDefaultModel()).defaultModelId).toBeNull()
  })

  it('turns the override on and reads it back', async () => {
    expect(await setGlobalModelOverride(true)).toBe(true)
    expect(await getDefaultModel()).toEqual({ defaultModelId: null, globalModelOverride: true })
  })

  it('reads the model traffic as a list of buckets, empty before any call', async () => {
    expect(await getModelTraffic()).toEqual([])
  })

  it('lists a vLLM app served without tool calling with why it cannot run Koala\'s chats, and refuses it as the default in the words the page shows', async () => {
    await backend.db.infrastructure.saveDeployment({ id: 'vllm-plain', name: 'Qwen-Plain', appType: 'vllm', status: 'running', clusterId: 'machine-desk', namespace: 'qwen-plain', strategy: 'native', ownerId: owner.id, vllmModel: 'Qwen/Qwen2.5-0.5B-Instruct', vllmGpuCount: 1 })
    const problem = 'It is served without tool calling, which every Koala chat uses: turn tool calling on in its settings.'
    expect((await listModels()).find((model) => model.id === 'vllm-plain')).toMatchObject({ kind: 'vllm', chatProblem: problem })
    const before = (await getDefaultModel()).defaultModelId
    await expect(setDefaultModel('vllm-plain')).rejects.toMatchObject({ response: { status: 400, data: { error: `Qwen-Plain cannot run Koala's chats. ${problem}` } } })
    expect((await getDefaultModel()).defaultModelId).toBe(before)
    await backend.db.infrastructure.deleteDeployment('vllm-plain')
  })

  it('shows another person none of the first person\'s models', async () => {
    await backend.signInAnother('second@koala.test')
    expect(await listModels()).toEqual([])
    await expect(setDefaultModel('tabby-qwen')).rejects.toMatchObject({ response: { status: 404 } })
  })
})
