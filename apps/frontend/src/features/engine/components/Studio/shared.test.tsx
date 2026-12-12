import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useAddMcpServer, useDeleteExtension, useRemoveMcpServer, useRemoveOperation } from './shared'

const api = vi.hoisted(() => ({
  deleteExtension: vi.fn(),
  removeOperation: vi.fn(),
  addMcpServer: vi.fn(),
  removeMcpServer: vi.fn(),
}))

vi.mock('../../api/engine', async (actual) => ({
  ...(await actual<typeof import('../../api/engine')>()),
  deleteExtension: api.deleteExtension,
  removeOperation: api.removeOperation,
}))

vi.mock('../../api/mcp', async (actual) => ({
  ...(await actual<typeof import('../../api/mcp')>()),
  addMcpServer: api.addMcpServer,
  removeMcpServer: api.removeMcpServer,
}))

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}>{children}</QueryClientProvider>
)

afterEach(() => { vi.clearAllMocks() })

describe('changing an extension from the Studio', () => {
  it('deletes the extension named, and tells the person why when the server refuses', async () => {
    api.deleteExtension.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('the extension is in use by an agent'))
    const refused = vi.fn()
    const { result } = renderHook(() => useDeleteExtension(refused), { wrapper })

    await act(async () => { await result.current.mutateAsync('ext-1') })
    expect(api.deleteExtension).toHaveBeenCalledWith('ext-1')
    expect(refused).not.toHaveBeenCalled()

    act(() => { result.current.mutate('ext-2') })
    await waitFor(() => expect(refused).toHaveBeenCalledWith('the extension is in use by an agent'))
  })

  it('removes one operation from its extension, and tells the person why when the server refuses', async () => {
    api.removeOperation.mockRejectedValueOnce(new Error('a procedure still uses this operation'))
    const refused = vi.fn()
    const { result } = renderHook(() => useRemoveOperation(refused), { wrapper })

    act(() => { result.current.mutate({ extension: 'ext-1', name: 'summarise' }) })
    await waitFor(() => expect(refused).toHaveBeenCalledWith('a procedure still uses this operation'))
    expect(api.removeOperation).toHaveBeenCalledWith('ext-1', 'summarise')
  })
})

describe('changing the MCP catalogue from the Studio', () => {
  it('hands the server the catalogue added to whoever asked, once it is added', async () => {
    const server = { id: 'mcp-1', name: 'files' }
    api.addMcpServer.mockResolvedValueOnce(server)
    const added = vi.fn()
    const { result } = renderHook(() => useAddMcpServer(added), { wrapper })

    await act(async () => { await result.current.mutateAsync({ name: 'files' } as never) })
    expect(added).toHaveBeenCalledWith(server)
  })

  it('says a server was removed only once the catalogue removed it', async () => {
    api.removeMcpServer.mockResolvedValueOnce(undefined)
    const removed = vi.fn()
    const { result } = renderHook(() => useRemoveMcpServer(removed), { wrapper })

    expect(removed).not.toHaveBeenCalled()
    await act(async () => { await result.current.mutateAsync('mcp-1' as never) })
    expect(removed).toHaveBeenCalledTimes(1)
  })
})
