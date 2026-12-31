import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../../../api/client'
import { Queried } from '../../../test/queried'
import { saysItCouldNotRead } from '../../../test/read-failed'
import { refused } from '../../../test/refused'
import { useDefaultModel } from '../api'
import { DownloadedOnMachines, OnYourMachines } from './LocalModels'

vi.mock('../../../api/client', async (importOriginal) => (await import('../../../test/mocked-api')).mockedApi(importOriginal, 'get', 'put', 'delete'))

vi.mock('../../platform/stores/socket', () => import('../../../test/socket-events'))

const get = vi.mocked(api.get)
const put = vi.mocked(api.put)

const device = (id: string, online: boolean) => ({ id, name: id, rootDir: '/koala', createdAt: '2026-01-01T00:00:00.000Z', online, agents: [], manualAgents: [], agentSignIns: {} })
const weights = {
  models: [
    { cache: 'vllm-model-cache', folder: 'qwen-qwen3-8b', sizeBytes: 16e9, complete: true, usedBy: [{ id: 'd1', name: 'chat' }] },
    { cache: 'radiance-model-cache', folder: 'minicpm-rad', sizeBytes: 3e9, complete: false, usedBy: [] },
  ],
  totalBytes: 19e9,
}

const answers = new Map<string, unknown>()
const failsOnce = new Map<string, Error>()

const answering = () => get.mockImplementation(async (path: string) => {
  const failure = failsOnce.get(path)
  if (failure) {
    failsOnce.delete(path)
    throw failure
  }
  if (!answers.has(path)) throw new Error(`nothing answers ${path}`)
  return { data: answers.get(path) }
})

beforeEach(() => {
  vi.resetAllMocks()
  answers.clear()
  failsOnce.clear()
  answers.set('/clusters', [{ id: 'c1', name: 'Desk' }])
  answers.set('/models/rate-limits', { buckets: [] })
  answering()
})

describe('the models running on a person\'s machines', () => {
  const house = { id: 'm1', name: 'house', source: 'deployment', sourceLabel: 'vLLM', model: 'Qwen/Qwen3-8B', clusterId: 'c1', contextTokens: 32768 }
  const onTheMesh = { id: 'm2', name: 'attic', source: 'endpoint', sourceLabel: 'Ollama', model: 'llama3', isMesh: true, chatProblem: 'It cannot call tools' }
  const elsewhere = { id: 'm3', name: 'cloud', source: 'endpoint', model: 'openai/gpt', isMesh: false }
  let chosen: string | null

  const Default = () => <p>default is {useDefaultModel(true).data?.defaultModelId ?? 'none'}</p>
  const showRunning = async () => {
    render(<Queried><OnYourMachines /><Default /></Queried>)
    await screen.findByText('Qwen/Qwen3-8B · house')
    await screen.findByText('default is none')
  }
  const row = (name: string) => within(screen.getByText(name).closest('li')!)

  beforeEach(() => {
    chosen = null
    answers.set('/models', [house, onTheMesh, elsewhere])
    get.mockImplementation(async (path: string) => {
      if (path === '/models/default') return { data: { defaultModelId: chosen, globalModelOverride: false } }
      if (!answers.has(path)) throw new Error(`nothing answers ${path}`)
      return { data: answers.get(path) }
    })
  })

  it('lists each with the machine it runs on, and leaves out those running elsewhere', async () => {
    await showRunning()
    expect(row('Qwen/Qwen3-8B · house').getByText('vLLM · Desk · 33k')).toBeInTheDocument()
    expect(row('llama3').getByText('Ollama · on your mesh')).toBeInTheDocument()
    expect(screen.queryByText('openai/gpt')).toBeNull()
  })

  it('makes the one picked the default, and offers it for none that cannot run a chat, saying why', async () => {
    put.mockImplementation(async (_path, body) => { chosen = (body as { modelId: string }).modelId; return { data: { defaultModelId: chosen } } })
    await showRunning()
    expect(row('llama3').getByRole('button', { name: 'Make llama3 the default' })).toBeDisabled()
    expect(row('llama3').getByText('It cannot call tools')).toBeInTheDocument()

    fireEvent.click(row('Qwen/Qwen3-8B · house').getByRole('button', { name: 'Make Qwen/Qwen3-8B · house the default' }))
    expect(await screen.findByText('default is m1')).toBeInTheDocument()
    expect(put).toHaveBeenCalledWith('/models/default', { modelId: 'm1' })
  })

  it('says why when the default could not be changed', async () => {
    put.mockRejectedValue(refused(409, { error: 'Only the owner can change the default model' }))
    await showRunning()
    fireEvent.click(row('Qwen/Qwen3-8B · house').getByRole('button', { name: 'Make Qwen/Qwen3-8B · house the default' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Only the owner can change the default model')
    expect(screen.getByText('default is none')).toBeInTheDocument()
  })

  it('goes to where each is managed: the app that serves it, or the connection that reaches it', async () => {
    await showRunning()
    expect(row('Qwen/Qwen3-8B · house').getByRole('link', { name: 'Manage Qwen/Qwen3-8B · house' })).toHaveAttribute('href', '#/apps/m1')
    expect(row('llama3').getByRole('link', { name: 'Manage llama3' })).toHaveAttribute('href', '#/settings/connections')
  })

  it('says nothing runs yet when nothing does, and how to start', async () => {
    answers.set('/models', [elsewhere])
    render(<Queried><OnYourMachines /></Queried>)
    expect(await screen.findByText(/Nothing is running yet/)).toBeInTheDocument()
  })
})

describe('what is downloaded on each machine and not running', () => {
  const show = () => render(<Queried><DownloadedOnMachines /></Queried>)

  beforeEach(() => {
    answers.set('/mesh/local-agents', [device('desk', true)])
    answers.set('/mesh/local-agents/desk/models', weights)
  })

  it('names each machine with the way to everything it keeps, where a model in use is seen too', async () => {
    show()
    expect(await screen.findByRole('link', { name: 'desk' })).toHaveAttribute('href', '#/machines/desk/models')
  })

  it('lists each machine\'s unused weights with their size, calls unfinished ones partial, and leaves out those an app uses', async () => {
    show()
    const row = (await screen.findByText('minicpm-rad')).closest('li')!
    expect(row).toHaveTextContent('desk · 2.8 GB · partial')
    expect(screen.queryByText('qwen-qwen3-8b')).toBeNull()
  })

  it('says every model a machine keeps is in use when all are', async () => {
    answers.set('/mesh/local-agents/desk/models', { models: [weights.models[0]], totalBytes: 16e9 })
    show()
    expect(await screen.findByText('Every model downloaded on this machine is used by an app.')).toBeInTheDocument()
  })

  it('says a machine\'s downloads could not be read, and why, with Try again, rather than showing none', async () => {
    failsOnce.set('/mesh/local-agents/desk/models', new Error('desk did not answer'))
    show()
    await saysItCouldNotRead('downloaded models on desk', 'desk did not answer', () => screen.findByText('minicpm-rad'))
  })

  it('says the machines themselves could not be read', async () => {
    failsOnce.set('/mesh/local-agents', new Error('Request failed with status code 502'))
    show()
    await saysItCouldNotRead('machines', 'Request failed with status code 502', () => screen.findByText('minicpm-rad'))
  })

  it('says a machine keeps none when it was read and keeps none, and that an offline one cannot be read', async () => {
    answers.set('/mesh/local-agents', [device('desk', true), device('laptop', false)])
    answers.set('/mesh/local-agents/desk/models', { models: [], totalBytes: 0 })
    show()
    expect(await screen.findByText('No downloaded models on this machine.')).toBeInTheDocument()
    expect(screen.getByText('laptop')).toBeInTheDocument()
    expect(screen.getByText(/agent is offline/)).toBeInTheDocument()
  })

  it('says there are no machines to keep a model when the person has none', async () => {
    answers.set('/mesh/local-agents', [])
    show()
    expect(await screen.findByText(/You have no machines yet/)).toBeInTheDocument()
  })
})
