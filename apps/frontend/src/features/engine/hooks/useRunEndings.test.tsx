import { renderHook } from '@testing-library/react'
import { describe, it, expect, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { useRunEndings } from './useRunEndings'

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>
)

describe('how the runs ended', () => {
  it('says it could not read how the runs ended rather than that they have not', async () => {
    const read = vi.fn().mockRejectedValueOnce(new Error('Request failed with status code 502')).mockResolvedValue([{ runId: 'run-1', ended: { how: 'finished', at: 't' } }])
    const { result } = renderHook(() => useRunEndings(['run-1'], read), { wrapper })
    await vi.waitFor(() => expect(result.current.unread?.what).toBe('how the run ended'))
    expect(result.current.endings).toBeUndefined()
    result.current.unread?.retry()
    await vi.waitFor(() => expect(result.current.endings?.[0]?.ended?.how).toBe('finished'))
    expect(result.current.unread).toBeUndefined()
  })
})
