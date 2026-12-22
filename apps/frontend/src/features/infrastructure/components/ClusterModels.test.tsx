import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

vi.mock('../../../api/client', async (importOriginal) => (await import('../../../test/mocked-api')).mockedApi(importOriginal, 'get'))

import { api } from '../../../api/client'
import { ClusterModels } from './ClusterModels'
import { saysItCouldNotRead } from '../../../test/read-failed'

const get = vi.mocked(api.get)

const device = (online: boolean) => ({
  id: 'machine-koala',
  name: 'box',
  rootDir: '/koala',
  createdAt: '2026-01-01T00:00:00.000Z',
  online,
  agents: [],
  manualAgents: [],
  agentSignIns: {},
})

const weights = {
  models: [
    { cache: 'vllm-model-cache', folder: 'qwen-qwen2-5-0-5b-instruct', sizeBytes: 1000000000, complete: true, usedBy: [{ id: 'app-1', name: 'chat' }] },
    { cache: 'radiance-model-cache', folder: 'minicpm5-rad', sizeBytes: 3267162194, complete: false, usedBy: [] },
  ],
  totalBytes: 4267162194,
}

const renderPanel = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <ClusterModels machineId="machine-koala" />
  </QueryClientProvider>,
)

describe('ClusterModels', () => {
  it('lists the weights the machine keeps, with their engine, size and what runs them, and links to running a model', async () => {
    get.mockResolvedValueOnce({ data: [device(true)] }).mockResolvedValueOnce({ data: weights })
    renderPanel()
    expect(await screen.findByText('qwen-qwen2-5-0-5b-instruct')).toBeInTheDocument()
    expect(screen.getByText('minicpm5-rad')).toBeInTheDocument()
    expect(screen.getByText('vLLM')).toBeInTheDocument()
    expect(screen.getByText('Radiance')).toBeInTheDocument()
    expect(screen.getByText('running in chat')).toBeInTheDocument()
    expect(screen.getByText('partial')).toBeInTheDocument()
    expect(screen.getByText(/of weights/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Run a model' })).toHaveAttribute('href', '#/studio/models')
  })

  it('says the agent is offline when the machine is not connected', async () => {
    get.mockResolvedValueOnce({ data: [device(false)] })
    renderPanel()
    expect(await screen.findByTestId('cluster-models-offline')).toBeInTheDocument()
  })

  it('says it could not read the model cache, with Try again, and shows the weights once it reads them', async () => {
    get.mockResolvedValueOnce({ data: [device(true)] }).mockRejectedValueOnce(new Error('Request failed with status code 502')).mockResolvedValueOnce({ data: weights })
    renderPanel()
    await saysItCouldNotRead('downloaded models on box', 'Request failed with status code 502', () => screen.findByText('qwen-qwen2-5-0-5b-instruct'))
  })
})
