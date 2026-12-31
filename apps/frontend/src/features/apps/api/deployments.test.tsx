import { renderHook } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../../../api/client', async (importOriginal) => (await import('../../../test/mocked-api')).mockedApi(importOriginal, 'get', 'post', 'delete'))

import { api } from '../../../api/client'
import { AWKWARD_ID, AWKWARD_SEGMENT } from '../../../test/awkward-id'
import type { Deployment } from '../types/deployment'
import { destroyResource, planDeploy, useDeployPlan, useDeploymentPods, useDiagnostics, useHelmStatus, useResourcePlan } from './deployments'

const get = vi.mocked(api.get)
const post = vi.mocked(api.post)
const del = vi.mocked(api.delete)

const withQueries = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
}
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
    const { result, rerender } = renderHook(({ enabled }) => useDeployPlan(REQUEST, enabled), { wrapper: withQueries(), initialProps: { enabled: false } })
    expect(post).not.toHaveBeenCalled()
    rerender({ enabled: true })

    await vi.waitFor(() => expect(result.current.data).toEqual(PLAN))
    expect(post).toHaveBeenCalledWith('/deployments/plan', REQUEST)
  })
})

describe('what an app\'s page reads of it, only once it is opened', () => {
  it.each([
    { what: 'its pods', use: useDeploymentPods, path: 'pods', answer: { pods: [{ name: 'p' }], namespace: 'n' }, shows: [{ name: 'p' }], shown: (r: unknown) => (r as ReturnType<typeof useDeploymentPods>).pods },
    { what: 'its release', use: useHelmStatus, path: 'helm', answer: { status: 'deployed' }, shows: { status: 'deployed' }, shown: (r: unknown) => (r as ReturnType<typeof useHelmStatus>).data },
    { what: 'its diagnostics', use: useDiagnostics, path: 'diagnostics', answer: { content: 'c' }, shows: { content: 'c' }, shown: (r: unknown) => (r as ReturnType<typeof useDiagnostics>).data },
  ])('reads $what for the app it names only when the page asks', async ({ use, path, answer, shows, shown }) => {
    get.mockResolvedValue({ data: answer })
    const { result, rerender } = renderHook(({ id, enabled }) => use(id, enabled), { wrapper: withQueries(), initialProps: { id: AWKWARD_ID as string | undefined, enabled: false } })
    rerender({ id: undefined, enabled: true })
    expect(get).not.toHaveBeenCalled()
    rerender({ id: AWKWARD_ID, enabled: true })
    await vi.waitFor(() => expect(shown(result.current)).toEqual(shows))
    expect(get).toHaveBeenCalledWith(`/deployments/${AWKWARD_SEGMENT}/${path}`)
  })

  it('says its pods could not be read, naming no namespace it did not read, rather than that there are none', async () => {
    get.mockRejectedValue(new Error('Request failed with status code 502'))
    const { result } = renderHook(() => useDeploymentPods(AWKWARD_ID, true), { wrapper: withQueries() })
    await vi.waitFor(() => expect(result.current.unread?.what).toBe('pods'))
    expect(result.current.namespace).toBeUndefined()
  })

  it('plans the resources only of a TabbyAPI app', async () => {
    const plan = { applicable: true, memoryLimit: '8Gi' }
    get.mockResolvedValue({ data: plan })
    const { result, rerender } = renderHook(({ deployment }) => useResourcePlan(deployment), {
      wrapper: withQueries(), initialProps: { deployment: { id: AWKWARD_ID, appType: 'vllm' } as Deployment },
    })
    expect(get).not.toHaveBeenCalled()
    rerender({ deployment: { id: AWKWARD_ID, appType: 'tabbyapi' } as Deployment })
    await vi.waitFor(() => expect(result.current.data).toEqual(plan))
    expect(get).toHaveBeenCalledWith(`/deployments/${AWKWARD_SEGMENT}/resource-plan`)
  })
})

describe('destroying an app', () => {
  it('deletes the deployment without removeModel unless explicitly asked', async () => {
    del.mockResolvedValue({ data: {} })
    await destroyResource('dep-1')
    expect(del).toHaveBeenCalledWith('/deployments/dep-1')

    del.mockClear()
    await destroyResource('dep-1', { removeModel: true })
    expect(del).toHaveBeenCalledWith('/deployments/dep-1', { params: { removeModel: 'true' }, data: { removeModel: true } })
  })
})
