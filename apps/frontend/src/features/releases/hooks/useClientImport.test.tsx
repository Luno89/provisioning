import { renderHook } from '@testing-library/react'
import { describe, it, expect, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { useClientImport } from './useClientImport'

vi.mock('../api/client-import', async (orig) => ({ ...(await orig<typeof import('../api/client-import')>()), getImport: vi.fn() }))
const { getImport } = await import('../api/client-import')

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>
)

describe('a project\'s import of a client\'s database', () => {
  it('says it could not read the import rather than that there is none to offer', async () => {
    vi.mocked(getImport).mockRejectedValueOnce(new Error('Request failed with status code 502')).mockResolvedValue({ open: true })
    const { result } = renderHook(() => useClientImport('p1'), { wrapper })
    await vi.waitFor(() => expect(result.current.unread?.what).toBe('import of a client\'s database'))
    expect(result.current.view).toBeUndefined()
    result.current.unread?.retry()
    await vi.waitFor(() => expect(result.current.view).toEqual({ open: true }))
  })
})
