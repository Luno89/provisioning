import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../../../api/client'
import { saysItCouldNotRead } from '../../../test/read-failed'
import { DownloadedOnMachines } from './LocalModels'

vi.mock('../../../api/client', async (importOriginal) => (await import('../../../test/mocked-api')).mockedApi(importOriginal, 'get'))

const get = vi.mocked(api.get)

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

describe('what is downloaded on each machine', () => {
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
