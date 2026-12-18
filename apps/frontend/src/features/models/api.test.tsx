import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const asked = vi.hoisted(() => [] as { method: 'GET' | 'POST'; path: string; body: unknown }[])

vi.mock('../../api/client', () => ({
  api: {
    get: async (path: string, config?: { params?: unknown }) => {
      asked.push({ method: 'GET', path, body: config?.params })
      const data = path === '/registry/tags'
        ? { tags: [], page: 1, pageSize: 30, total: 0, totalPages: 1, sort: 'newest' }
        : path === '/models/hf-size' ? { bytes: 1 } : []
      return { data }
    },
    post: async (path: string, body: unknown) => {
      asked.push({ method: 'POST', path, body })
      return { data: { parser: 'hermes', source: 'card', sourceLabel: 'from the model\'s card', image: 'vllm/vllm-openai:v0.32.0', hfRevision: 'main', checkedAt: 't', cached: false, availableParsers: [] } }
    },
  },
  errorMessage: (err: unknown) => String(err),
}))

const { listToolCallParsers, pickToolCallParser, useHfBranches, useHfModelSize, useImageTags, useRadFiles, useTabbyImageTags, useToolCallParserPick, TABBY_IMAGE_REPO } = await import('./api')

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>
)

const askedFor = async (count: number) => { await waitFor(() => { expect(asked).toHaveLength(count) }) }

describe('what the model wizard asks the backend', () => {
  afterEach(() => { asked.length = 0 })

  it('asks for an image\'s tags by repository, page, size and order', async () => {
    renderHook(() => useImageTags('vllm/vllm-openai', true, { page: 2, pageSize: 30, sort: 'newest' }), { wrapper })
    await askedFor(1)
    expect(asked[0]).toEqual({ method: 'GET', path: '/registry/tags', body: { repo: 'vllm/vllm-openai', page: 2, pageSize: 30, sort: 'newest' } })
  })

  it('asks for the .rad files of the StillDeadcode model picked, and nothing before one is picked', async () => {
    renderHook(() => useRadFiles('', true), { wrapper })
    renderHook(() => useRadFiles('StillDeadcode/qwen3.8-27b-iqr-v4', false), { wrapper })
    renderHook(() => useRadFiles('StillDeadcode/qwen3.8-27b-iqr-v4', true), { wrapper })
    await askedFor(1)
    expect(asked[0]).toEqual({ method: 'GET', path: '/models/rad-files', body: { repo: 'StillDeadcode/qwen3.8-27b-iqr-v4' } })
  })

  it('asks for a model\'s size and leaves out the revision the person left empty', async () => {
    renderHook(() => useHfModelSize({ repo: 'Qwen/Qwen2.5-0.5B-Instruct', revision: '' }, true), { wrapper })
    await askedFor(1)
    expect(asked[0]).toEqual({ method: 'GET', path: '/models/hf-size', body: { repo: 'Qwen/Qwen2.5-0.5B-Instruct', revision: undefined } })
  })

  it('asks for TabbyAPI\'s published tags and the ones this machine holds', async () => {
    renderHook(() => useTabbyImageTags(true), { wrapper })
    await askedFor(2)
    expect(asked).toEqual(expect.arrayContaining([
      { method: 'GET', path: '/registry/tags', body: { repo: TABBY_IMAGE_REPO, pageSize: 100 } },
      { method: 'GET', path: '/registry/local-tags', body: { repo: TABBY_IMAGE_REPO } },
    ]))
  })

  it('asks for a model\'s branches by repository', async () => {
    renderHook(() => useHfBranches('Qwen/Qwen2.5-0.5B-Instruct', true), { wrapper })
    await askedFor(1)
    expect(asked[0]).toEqual({ method: 'GET', path: '/models/hf-branches', body: { repo: 'Qwen/Qwen2.5-0.5B-Instruct' } })
  })

  it('scopes tool call parser listing and picking to the server image and sends Look again to /refresh', async () => {
    await listToolCallParsers({ appType: 'vllm', vendor: 'amd', webTag: 'v0.9.0' })
    await pickToolCallParser('Qwen/Qwen3-8B', 'hf_tok', { appType: 'vllm', vendor: 'nvidia' })
    await pickToolCallParser('Qwen/Qwen3-8B', '', { appType: 'tabbyapi', tabbyImageTag: 'v0.30.0' }, true)
    expect(asked).toEqual([
      { method: 'GET', path: '/tool-call-parsers', body: { appType: 'vllm', vendor: 'amd', webTag: 'v0.9.0' } },
      { method: 'POST', path: '/tool-call-parsers/pick', body: { model: 'Qwen/Qwen3-8B', hfToken: 'hf_tok', appType: 'vllm', vendor: 'nvidia' } },
      { method: 'POST', path: '/tool-call-parsers/refresh', body: { model: 'Qwen/Qwen3-8B', appType: 'tabbyapi', tabbyImageTag: 'v0.30.0', refresh: true } },
    ])
    asked.length = 0
    const { result } = renderHook(() => useToolCallParserPick('Qwen/Qwen3-8B', '', true, { appType: 'vllm', vendor: 'nvidia' }), { wrapper })
    await askedFor(1)
    expect(asked[0]).toEqual({ method: 'POST', path: '/tool-call-parsers/pick', body: { model: 'Qwen/Qwen3-8B', appType: 'vllm', vendor: 'nvidia' } })
    act(() => { result.current.lookAgain() })
    await askedFor(2)
    expect(asked[1]).toEqual({ method: 'POST', path: '/tool-call-parsers/refresh', body: { model: 'Qwen/Qwen3-8B', appType: 'vllm', vendor: 'nvidia', refresh: true } })
  })
})
