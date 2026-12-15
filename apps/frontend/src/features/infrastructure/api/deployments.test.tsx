import { renderHook } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../../../api/client', async (importOriginal) => (await import('../../../test/mocked-api')).mockedApi(importOriginal, 'post'))

import { api } from '../../../api/client'
import { planDeploy, useDeployPlan } from './deployments'

const post = vi.mocked(api.post)
const PLAN = { context: { fits: true as const, maxContext: 32768, reason: 'the weights and 32768 tokens of cache fit on the machine\'s GPUs' } }
const REQUEST = { appType: 'vllm', clusterId: 'machine-desk', vllmModel: 'acme/tiny', vllmGpuCount: 1 }

beforeEach(() => {
  vi.clearAllMocks()
})

describe('planning a deploy before it is made', () => {
  it('asks the backend to plan the wizard\'s request as it stands, and answers the plan it gives', async () => {
    post.mockResolvedValue({ data: PLAN })
    await expect(planDeploy(REQUEST)).resolves.toEqual(PLAN)
    expect(post).toHaveBeenCalledWith('/deployments/plan', REQUEST)
  })

  it('plans only once the wizard says it may, and shows the plan for the request it was given', async () => {
    post.mockResolvedValue({ data: PLAN })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>

    const { result, rerender } = renderHook(({ enabled }) => useDeployPlan(REQUEST, enabled), { wrapper, initialProps: { enabled: false } })
    expect(post).not.toHaveBeenCalled()
    rerender({ enabled: true })

    await vi.waitFor(() => expect(result.current.data).toEqual(PLAN))
    expect(post).toHaveBeenCalledWith('/deployments/plan', REQUEST)
  })
})
