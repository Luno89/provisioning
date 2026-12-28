import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../../../api/client'
import { Queried } from '../../../test/queried'
import { saysItCouldNotRead } from '../../../test/read-failed'
import { refused } from '../../../test/refused'
import { useShellStore } from '../../platform'
import { useDefaultModel } from '../api'
import { DownloadedOnMachines, OnYourMachines } from './LocalModels'

vi.mock('../../../api/client', async (importOriginal) => (await import('../../../test/mocked-api')).mockedApi(importOriginal, 'get', 'put'))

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

const show = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><DownloadedOnMachines /></QueryClientProvider>)

beforeEach(() => { vi.resetAllMocks() })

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
    useShellStore.getState().setView('settings')
    get.mockImplementation(async (path: string) => ({ data: path === '/clusters' ? [{ id: 'c1', name: 'Desk' }] : path === '/models/default' ? { defaultModelId: chosen, globalModelOverride: false } : [house, onTheMesh, elsewhere] }))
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
    expect(row('llama3').getByRole('button', { name: 'Make default' })).toBeDisabled()
    expect(row('llama3').getByText('It cannot call tools')).toBeInTheDocument()

    fireEvent.click(row('Qwen/Qwen3-8B · house').getByRole('button', { name: 'Make default' }))
    expect(await screen.findByText('default is m1')).toBeInTheDocument()
    expect(put).toHaveBeenCalledWith('/models/default', { modelId: 'm1' })
  })

  it('says why when the default could not be changed', async () => {
    put.mockRejectedValue(refused(409, { error: 'Only the owner can change the default model' }))
    await showRunning()
    fireEvent.click(row('Qwen/Qwen3-8B · house').getByRole('button', { name: 'Make default' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Only the owner can change the default model')
    expect(screen.getByText('default is none')).toBeInTheDocument()
  })

  it('goes to where the model\'s app is managed', async () => {
    await showRunning()
    fireEvent.click(row('Qwen/Qwen3-8B · house').getByRole('button', { name: 'Manage' }))
    await waitFor(() => expect(useShellStore.getState().view).toBe('infrastructure'))
  })
})

describe('what is downloaded on each machine', () => {
  it('goes to My Machines, where downloaded weights are removed', async () => {
    useShellStore.getState().setView('settings')
    get.mockResolvedValueOnce({ data: [device('desk', true)] }).mockResolvedValueOnce({ data: weights })
    show()
    fireEvent.click(await screen.findByRole('button', { name: 'Remove in My Machines' }))
    expect(useShellStore.getState().view).toBe('mesh')
  })

  it('lists each machine\'s weights with their size and what uses them, and calls unfinished ones partial', async () => {
    get.mockResolvedValueOnce({ data: [device('desk', true)] }).mockResolvedValueOnce({ data: weights })
    show()
    expect(await screen.findByText('qwen-qwen3-8b')).toBeInTheDocument()
    expect(screen.getByText('16.0 GB · used by chat')).toBeInTheDocument()
    expect(screen.getByText('3.0 GB · partial')).toBeInTheDocument()
  })

  it('says a machine\'s downloads could not be read, and why, with Try again, rather than showing none', async () => {
    get.mockResolvedValueOnce({ data: [device('desk', true)] }).mockRejectedValueOnce(new Error('desk did not answer')).mockResolvedValueOnce({ data: weights })
    show()
    await saysItCouldNotRead('downloaded models on desk', 'desk did not answer', () => screen.findByText('qwen-qwen3-8b'))
  })

  it('says the machines themselves could not be read', async () => {
    get.mockRejectedValueOnce(new Error('Request failed with status code 502')).mockResolvedValueOnce({ data: [device('desk', true)] }).mockResolvedValueOnce({ data: weights })
    show()
    await saysItCouldNotRead('machines', 'Request failed with status code 502', () => screen.findByText('qwen-qwen3-8b'))
  })

  it('says a machine keeps none when it was read and keeps none, and that an offline one cannot be read', async () => {
    get.mockResolvedValueOnce({ data: [device('desk', true), device('laptop', false)] }).mockResolvedValueOnce({ data: { models: [], totalBytes: 0 } })
    show()
    expect(await screen.findByText('No downloaded models on this machine.')).toBeInTheDocument()
    expect(screen.getByText('laptop')).toBeInTheDocument()
    expect(screen.getByText(/agent is offline/)).toBeInTheDocument()
  })
})
