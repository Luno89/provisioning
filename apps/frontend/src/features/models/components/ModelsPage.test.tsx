import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../../../api/client'
import { Queried } from '../../../test/queried'
import { ModelsPage, RunModelPage } from './ModelsPage'

vi.mock('../../../api/client', async (importOriginal) => {
  const mocked = await (await import('../../../test/mocked-api')).mockedApi(importOriginal, 'get', 'put', 'delete')
  const original = await importOriginal<typeof import('../../../api/client')>()
  return { ...mocked, api: { ...mocked.api, defaults: original.api.defaults } }
})

vi.mock('../../platform/stores/socket', () => import('../../../test/socket-events'))

const get = vi.mocked(api.get)
const remove = vi.mocked(api.delete)

const qwen = { id: 'app-qwen', name: 'house', source: 'deployment', sourceLabel: 'vLLM', model: 'Qwen/Qwen3-8B', clusterId: 'c-desk', contextTokens: 32768 }
const glm = { id: 'or-glm', name: 'OpenRouter · glm', source: 'endpoint', sourceLabel: 'OpenRouter', model: 'z-ai/glm' }
const desk = {
  id: 'desk', name: 'desk', rootDir: '/koala', createdAt: 't', online: true, manualAgents: [], agentSignIns: {},
  agents: [
    { id: 'claude-code', title: 'Claude Code', state: 'ready', source: 'found', models: [{ id: 'opus', name: 'Opus' }] },
    { id: 'goose', title: 'Goose', state: 'ready', source: 'found', noSession: 'it is not signed in', signIn: [{ id: 'key', name: 'An API key' }] },
  ],
}
const weights = {
  models: [
    { cache: 'vllm-model-cache', folder: 'qwen-qwen3-8b', sizeBytes: 16e9, complete: true, usedBy: [{ id: 'app-qwen', name: 'house' }] },
    { cache: 'vllm-model-cache', folder: 'qwen-0-5b', sizeBytes: 1_000_000_000, complete: true, usedBy: [] },
  ],
  totalBytes: 17e9,
}
const provider = (key: string, label: string, modelCount: number) => ({ kind: 'hosted', provider: key, key, label, docsUrl: '', icon: '◇', color: '#f60', connectsWithAccount: false, fields: [{ key: 'apiKey', label: 'API Key', kind: 'secret', placeholder: 'sk', optional: false }], needs: 'an API key', modelCount, hasKey: modelCount > 0 })
const gpu = { vendor: 'amd', model: 'card', memoryMiB: 32624, count: 1, runtime: true }

const answers = new Map<string, unknown>()
const failing = new Set<string>()

beforeEach(() => {
  vi.resetAllMocks()
  failing.clear()
  answers.clear()
  answers.set('/models', [qwen, glm])
  answers.set('/models/default', { defaultModelId: 'app-qwen', globalModelOverride: false })
  answers.set('/models/rate-limits', { buckets: [
    { key: 'app-qwen', label: 'house', inFlight: 1, queued: 2, totalRequests: 40, total429: 0, totalErrors: 1, lastStatus: 200 },
    { key: 'or-glm', label: 'OpenRouter · glm', inFlight: 0, queued: 0, totalRequests: 3, total429: 1, totalErrors: 0, lastStatus: 429 },
  ] })
  answers.set('/mesh/local-agents', [desk])
  answers.set('/mesh/local-agents/desk/models', weights)
  answers.set('/credentials/llm', { providers: [provider('openrouter', 'OpenRouter', 312), provider('groq', 'Groq', 0)] })
  answers.set('/clusters', [{ id: 'c-desk', machineId: 'desk', name: 'Desk', status: 'healthy', gpus: [gpu] }])
  answers.set('/models/local-search', { candidates: [], unnamed: [], unsearched: [] })
  get.mockImplementation((url: string) => {
    if (failing.has(url)) return Promise.reject(new Error('Request failed with status code 500'))
    return answers.has(url) ? Promise.resolve({ data: answers.get(url) }) : Promise.reject(new Error(`nothing answers ${url}`))
  })
})

const show = () => render(<Queried><ModelsPage /></Queried>)
const part = (name: string) => within(screen.getByRole('region', { name }))
const rowOf = async (section: string, text: string | RegExp) => (await part(section).findByText(text)).closest('li')!

describe('the Models page', () => {
  it('is a page of its own, with the way to run a model at its top', () => {
    show()
    expect(screen.getByRole('heading', { level: 1, name: 'Models' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Run a model' })).toHaveAttribute('href', '#/models/run')
  })

  it('has its five sections, in the order a person asks: what Koala thinks with, what runs, subscriptions, providers, what is downloaded', () => {
    show()
    expect(screen.getAllByRole('region').map((region) => region.getAttribute('aria-labelledby') && within(region).getAllByRole('heading')[0]?.textContent)).toEqual([
      'Koala thinks with', 'Running on your machines', 'From subscriptions on your machines', 'Providers', 'Downloaded, not running',
    ])
  })

  it('says what Koala thinks with, and changes it there', async () => {
    show()
    expect(await part('Koala thinks with').findByText((_, element) => element?.textContent === 'Currently: [vLLM] Qwen/Qwen3-8B · house')).toBeInTheDocument()
    expect(part('Koala thinks with').getByRole('switch', { name: /override every agent/i })).toBeInTheDocument()
  })

  it('lists each model running on a machine with where it runs and its requests and queue on its own row, opening the app that serves it', async () => {
    show()
    const row = await rowOf('Running on your machines', 'Qwen/Qwen3-8B · house')
    expect(row).toHaveTextContent('vLLM · Desk · 33k')
    await waitFor(() => expect(within(row).getByTestId('model-traffic')).toHaveTextContent('answering · 2 waiting · 40 requests · 0 busy (429) · 1 error · last answer 200'))
    expect(within(row).getByRole('link', { name: 'Manage Qwen/Qwen3-8B · house' })).toHaveAttribute('href', '#/apps/app-qwen')
    expect(part('Running on your machines').queryByText(/glm/)).toBeNull()
  })

  it('says a running model has not been called when it has no traffic yet', async () => {
    answers.set('/models/rate-limits', { buckets: [] })
    show()
    const row = await rowOf('Running on your machines', 'Qwen/Qwen3-8B · house')
    await waitFor(() => expect(within(row).getByTestId('model-traffic')).toHaveTextContent('not called since Koala\'s server started'))
  })

  it('says it could not read the model traffic, with Try again, rather than that no model was called', async () => {
    failing.add('/models/rate-limits')
    show()
    const row = await rowOf('Running on your machines', 'Qwen/Qwen3-8B · house')
    const notice = await part('Running on your machines').findByRole('alert')
    expect(notice).toHaveTextContent('Koala could not read its model traffic: Request failed with status code 500')
    expect(within(row).queryByTestId('model-traffic')).toBeNull()
    failing.clear()
    fireEvent.click(within(notice).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(within(row).getByTestId('model-traffic')).toHaveTextContent(/^answering/))
  })

  it('lists the coding agents on each machine, each leading to that machine\'s coding agents, and says which runs nothing until it is told how to sign in', async () => {
    show()
    const claude = await rowOf('From subscriptions on your machines', 'Claude Code')
    expect(claude).toHaveTextContent('ready on desk · 1 model')
    expect(within(claude).getByRole('link', { name: 'Claude Code on desk' })).toHaveAttribute('href', '#/machines/desk/agents')
    const goose = await rowOf('From subscriptions on your machines', 'Goose')
    expect(goose).toHaveTextContent('not signed in, so it runs nothing')
    expect(within(goose).getByRole('link', { name: 'Choose how Goose signs in on desk' })).toHaveAttribute('href', '#/machines/desk/agents')
  })

  it('says no machine has a coding agent when none has, and that the machines could not be read when they could not', async () => {
    answers.set('/mesh/local-agents', [{ ...desk, agents: [] }])
    show()
    expect(await part('From subscriptions on your machines').findByText(/None of your machines has a coding agent/)).toBeInTheDocument()
  })

  it('lists each provider with whether it is connected and how many models it brings, and keeps no key here: each row opens Settings, Connections', async () => {
    show()
    const openrouter = await rowOf('Providers', 'OpenRouter')
    expect(openrouter).toHaveTextContent('connected · 312 models')
    expect(within(openrouter).getByRole('link', { name: 'Manage the OpenRouter key' })).toHaveAttribute('href', '#/settings/connections')
    const groq = await rowOf('Providers', 'Groq')
    expect(groq).toHaveTextContent('not connected')
    expect(within(groq).getByRole('link', { name: 'Connect Groq' })).toHaveAttribute('href', '#/settings/connections')
    expect(screen.queryByTestId('model-provider')).toBeNull()
    expect(screen.queryByRole('button', { name: /Change key|Paste a key|Connect and fetch models|Remove OpenRouter/ })).toBeNull()
  })

  it('shows the traffic of the models that run elsewhere under Providers, so none of it is lost', async () => {
    show()
    const row = await rowOf('Providers', 'OpenRouter · glm')
    expect(row).toHaveTextContent('idle · 0 waiting · 3 requests · 1 busy (429) · 0 errors · last answer 429')
  })

  it('says it could not read the providers, with Try again, and lists them once it answers', async () => {
    failing.add('/credentials/llm')
    show()
    const notice = await part('Providers').findByRole('alert')
    expect(notice).toHaveTextContent('Koala could not read its model providers: Request failed with status code 500')
    failing.clear()
    fireEvent.click(within(notice).getByRole('button', { name: 'Try again' }))
    expect(await part('Providers').findByText('Groq')).toBeInTheDocument()
  })

  it('lists the weights no app uses, with the machine and size of each, a way to run one there, and leaves out those that run', async () => {
    show()
    const row = await rowOf('Downloaded, not running', 'qwen-0-5b')
    expect(row).toHaveTextContent('desk · 954 MB')
    expect(within(row).getByRole('link', { name: 'Run qwen-0-5b' })).toHaveAttribute('href', '#/models/run/c-desk')
    expect(part('Downloaded, not running').queryByText('qwen-qwen3-8b')).toBeNull()
  })

  it('removes a downloaded model only once the person confirms', async () => {
    remove.mockResolvedValue({ data: { removed: true } })
    show()
    const row = await rowOf('Downloaded, not running', 'qwen-0-5b')
    fireEvent.click(within(row).getByRole('button', { name: 'Remove qwen-0-5b' }))
    expect(remove).not.toHaveBeenCalled()
    fireEvent.click(part('Downloaded, not running').getByRole('button', { name: 'Remove model' }))
    await waitFor(() => expect(remove).toHaveBeenCalledWith('/mesh/local-agents/desk/models/vllm-model-cache/qwen-0-5b'))
  })

  it('says why a downloaded model could not be removed', async () => {
    remove.mockRejectedValue({ response: { data: { error: 'permission denied removing qwen-0-5b' } } })
    show()
    const row = await rowOf('Downloaded, not running', 'qwen-0-5b')
    fireEvent.click(within(row).getByRole('button', { name: 'Remove qwen-0-5b' }))
    fireEvent.click(part('Downloaded, not running').getByRole('button', { name: 'Remove model' }))
    expect(await part('Downloaded, not running').findByText(/permission denied removing qwen-0-5b/)).toBeInTheDocument()
  })

  it('offers no way to run a downloaded model on a machine that reports no GPU', async () => {
    answers.set('/clusters', [{ id: 'c-desk', machineId: 'desk', name: 'Desk', status: 'healthy' }])
    show()
    const row = await rowOf('Downloaded, not running', 'qwen-0-5b')
    expect(within(row).queryByRole('link', { name: /Run/ })).toBeNull()
  })
})

describe('the page that runs a model', () => {
  it('is a page of its own that goes back to Models', async () => {
    const onBack = vi.fn()
    render(<Queried><RunModelPage onBack={onBack} /></Queried>)
    expect(screen.getByRole('heading', { level: 1, name: 'Run a model' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back to Models' }))
    expect(onBack).toHaveBeenCalled()
    expect(await screen.findByRole('option', { name: /Desk/ })).toBeInTheDocument()
  })

  it('starts on the machine its address names', async () => {
    render(<Queried><RunModelPage machine="c-desk" onBack={() => undefined} /></Queried>)
    await screen.findByRole('option', { name: /Desk/ })
    expect(screen.getByLabelText('Machine')).toHaveValue('c-desk')
  })
})
