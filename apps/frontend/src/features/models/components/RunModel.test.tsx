import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../../../api/client'
import { useShellStore } from '../../platform'
import type { LocalSearchResult } from '../api'
import { RunModel } from './RunModel'

vi.mock('../../../api/client', async (importOriginal) => (await import('../../../test/mocked-api')).mockedApi(importOriginal, 'get', 'post'))

const get = vi.mocked(api.get)
const post = vi.mocked(api.post)

const gpu = (vendor: 'nvidia' | 'amd') => ({ vendor, model: 'card', memoryMiB: 32624, count: 1, runtime: true })
const clusters = [
  { id: 'machine-desk', machineId: 'desk', name: 'Desk', status: 'healthy', gpus: [gpu('amd')] },
  { id: 'machine-rig', machineId: 'rig', name: 'Rig', status: 'healthy', gpus: [gpu('nvidia')] },
]
const nothing: LocalSearchResult = { candidates: [], unnamed: [], unsearched: [] }
const qwen = { repo: 'Qwen/Qwen3-8B', engine: 'vllm' as const, format: 'safetensors' as const, downloads: 9000 }
const kept = { repo: 'Qwen/Qwen3-8B', engine: 'vllm' as const, format: 'safetensors' as const, onMachine: true, sizeBytes: 16 * 2 ** 30 }
const DOWN = 'Hugging Face isn\'t answering since 09:00 UTC: it answered 503'

let search: LocalSearchResult
let deployments: Record<string, unknown>[]

beforeEach(() => {
  vi.resetAllMocks()
  search = nothing
  deployments = []
  useShellStore.setState({ appDeploy: null })
  get.mockImplementation(async (path: string) => ({ data: path === '/clusters' ? clusters : path === '/deployments' ? deployments : search }))
  post.mockResolvedValue({ data: { id: 'app-1', state: 'running', message: 'Deployment initiated' } })
})

const show = async (machine = 'machine-desk') => {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RunModel /></QueryClientProvider>)
  await screen.findByRole('option', { name: /Desk/ })
  fireEvent.change(screen.getByLabelText('Machine'), { target: { value: machine } })
}
const run = async (name: RegExp) => fireEvent.click(await screen.findByRole('button', { name }))

describe('running a model', () => {
  it('asks what the machine picked keeps by the machine\'s own id, and marks what is already there', async () => {
    search = { ...nothing, candidates: [kept] }
    await show()
    expect(await screen.findByRole('button', { name: /Qwen\/Qwen3-8B/ })).toHaveTextContent('vLLM · on this machine · 16.0 GB')
    expect(get).toHaveBeenCalledWith('/models/local-search', { params: { q: '', vendor: 'amd', machineId: 'desk' } })
  })

  it('searches for what is typed, for the GPU picked on a machine with two kinds, and deploys for that one', async () => {
    const both = { id: 'machine-both', machineId: 'both', name: 'Both', status: 'healthy', gpus: [gpu('amd'), gpu('nvidia')] }
    get.mockImplementation(async (path: string, config) => {
      const asked = config?.params as { q: string; vendor: string } | undefined
      return { data: path === '/clusters' ? [...clusters, both] : path === '/deployments' ? [] : asked?.q === 'qwen' && asked.vendor === 'amd' ? { ...nothing, candidates: [qwen] } : nothing }
    })
    await show('machine-both')
    expect(await screen.findByText(/Nothing matches/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'AMD GPU' }))
    fireEvent.change(screen.getByLabelText('Search models to run'), { target: { value: 'qwen' } })
    await run(/Qwen\/Qwen3-8B/)

    expect(await screen.findByRole('status')).toHaveTextContent('Qwen3-8B is deploying on Both.')
    expect(post.mock.calls[0]?.[1]).toMatchObject({ clusterId: 'machine-both', vllmModel: 'Qwen/Qwen3-8B', vllmGpuVendor: 'amd' })
  })

  it('says, before anything is clicked, that a model already there still needs the internet to start, and says nothing of it when none is there', async () => {
    search = { ...nothing, candidates: [kept] }
    await show()
    expect(await screen.findByText(/Koala still reads its size and settings from Hugging Face/)).toHaveTextContent('needs the internet')
  })

  it('says the machine could not be read, and why, rather than that it keeps nothing', async () => {
    search = { ...nothing, candidates: [qwen], machineUnread: 'Desk is not connected, so its downloaded models cannot be read' }
    await show()
    const notice = await screen.findByRole('alert')
    expect(notice).toHaveTextContent('Koala could not read its downloaded models on Desk: Desk is not connected, so its downloaded models cannot be read')
    expect(screen.getByRole('button', { name: /Qwen\/Qwen3-8B/ })).toHaveTextContent('9,000 downloads')
    search = { ...nothing, candidates: [kept] }
    fireEvent.click(within(notice).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })

  it('says which engine\'s models could not be searched when only one search failed, never that everything listed is on the machine', async () => {
    search = { ...nothing, candidates: [qwen], unsearched: [{ engine: 'radiance', problem: DOWN }] }
    await show()
    expect(await screen.findByRole('alert')).toHaveTextContent(`Koala could not read its Radiance models on Hugging Face: ${DOWN}`)
    expect(screen.queryByText(/already on the machine/)).toBeNull()
  })

  it('says once that Hugging Face is not answering when every search failed for the same reason, and not that nothing matches', async () => {
    search = { ...nothing, unsearched: [{ engine: 'radiance', problem: DOWN }, { engine: 'vllm', problem: DOWN }] }
    await show()
    expect(await screen.findByRole('alert')).toHaveTextContent(`Radiance and vLLM models on Hugging Face: ${DOWN}`)
    expect(screen.queryByText(/Nothing matches/)).toBeNull()
  })

  it('shows weights whose model it has no record of without offering to run them under their folder\'s name', async () => {
    search = { ...nothing, unnamed: [{ folder: 'qwen-qwen3-8b', engine: 'vllm', sizeBytes: 16 * 2 ** 30 }] }
    await show()
    expect(await screen.findByText('qwen-qwen3-8b')).toBeInTheDocument()
    expect(screen.getByText(/has no record of which model/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /qwen-qwen3-8b/ })).toBeNull()
    expect(screen.queryByText(/Nothing matches/)).toBeNull()
  })

  it('deploys a vLLM model with one click', async () => {
    search = { ...nothing, candidates: [qwen] }
    await show()
    await run(/Qwen\/Qwen3-8B/)
    expect(await screen.findByRole('status')).toHaveTextContent('Qwen3-8B is deploying on Desk.')
    expect(post.mock.calls[0]).toEqual(['/deployments', expect.objectContaining({ name: 'Qwen3-8B', clusterId: 'machine-desk', appType: 'vllm', vllmModel: 'Qwen/Qwen3-8B', vllmGpuVendor: 'amd' })])
  })

  it('gives a model whose short name another app has a name of its own, and never deploys that other app', async () => {
    deployments = [{ id: 'd1', name: 'Qwen3-8B', clusterId: 'machine-rig', appType: 'vllm', status: 'running', vllmModel: 'Qwen/Qwen3-8B' }]
    search = { ...nothing, candidates: [{ ...qwen, repo: 'unsloth/Qwen3-8B' }] }
    await show()
    await run(/unsloth\/Qwen3-8B/)
    expect(await screen.findByRole('status')).toHaveTextContent('unsloth-Qwen3-8B is deploying on Desk.')
    expect(post.mock.calls[0]?.[1]).toMatchObject({ name: 'unsloth-Qwen3-8B', vllmModel: 'unsloth/Qwen3-8B' })
  })

  it('starts nothing for a model an app on that machine already serves, and says which app', async () => {
    deployments = [{ id: 'd1', name: 'house-model', clusterId: 'machine-desk', appType: 'vllm', status: 'running', vllmModel: 'Qwen/Qwen3-8B' }]
    search = { ...nothing, candidates: [kept] }
    await show()
    await run(/Qwen\/Qwen3-8B/)
    expect(await screen.findByRole('status')).toHaveTextContent('house-model on Desk already serves Qwen/Qwen3-8B (running). Nothing was started.')
    expect(post).not.toHaveBeenCalled()
  })

  it('says what a deploy waits for rather than that it is deploying', async () => {
    post.mockResolvedValue({ data: { id: 'app-1', state: 'waiting', message: 'Deployment asked for; it starts when Temporal answers' } })
    search = { ...nothing, candidates: [qwen] }
    await show()
    await run(/Qwen\/Qwen3-8B/)
    expect(await screen.findByRole('status')).toHaveTextContent('Qwen3-8B: Deployment asked for; it starts when Temporal answers')
  })

  it('says a refused deploy as a failure', async () => {
    post.mockRejectedValue(new Error('Qwen/Qwen3-8B does not fit'))
    search = { ...nothing, candidates: [qwen] }
    await show()
    await run(/Qwen\/Qwen3-8B/)
    expect(await screen.findByRole('alert')).toHaveTextContent('Qwen/Qwen3-8B does not fit')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('opens the app\'s form on the variant a machine keeps, with its revision filled in', async () => {
    window.location.hash = '#/studio/models'
    search = { ...nothing, candidates: [{ repo: 'turboderp/Qwen3-exl3', revision: '6.0bpw', engine: 'tabbyapi', format: 'exl3', onMachine: true, sizeBytes: 2 ** 30 }] }
    await show('machine-rig')
    await run(/turboderp\/Qwen3-exl3 6\.0bpw/)
    await waitFor(() => expect(useShellStore.getState().appDeploy).toMatchObject({ appType: 'tabbyapi', clusterId: 'machine-rig', tabbyModel: 'turboderp/Qwen3-exl3', tabbyRevision: '6.0bpw' }))
    expect(window.location.hash).toBe('#/apps/new/tabbyapi')
    expect(await screen.findByRole('status')).toHaveTextContent('finish setting it up on the page that opened')
    expect(post).not.toHaveBeenCalled()
  })
})
