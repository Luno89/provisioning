import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

vi.mock('../../../api/client', async (importOriginal) => (await import('../../../test/mocked-api')).mockedApi(importOriginal, 'get'))

import { api } from '../../../api/client'
import { GpuPanel } from './GpuPanel'
import { saysItCouldNotRead } from '../../../test/read-failed'

const get = vi.mocked(api.get)

describe('GpuPanel', () => {
  it('says it could not read the GPU status, with Try again, and shows the GPUs once it reads them', async () => {
    get.mockRejectedValueOnce(new Error('Request failed with status code 502')).mockResolvedValue({ data: { vendor: 'NVIDIA', hasGpu: true, totalCapacity: 2, totalAllocatable: 2, totalAllocated: 1, availableGpus: 1, devicePlugins: [], gpuPods: [] } })
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <GpuPanel clusterId="machine-koala" />
      </QueryClientProvider>,
    )
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.queryByText('GPU status could not be read.')).toBeNull()
    await saysItCouldNotRead('GPU status', 'Request failed with status code 502', () => screen.findByTestId('gpu-panel'))
  })
})
