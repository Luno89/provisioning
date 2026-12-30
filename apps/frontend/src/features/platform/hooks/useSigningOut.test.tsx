import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClientProvider, useQuery } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { CanceledError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import type { ReactNode } from 'react'
import { api } from '../../../api/client'
import { koalaQueryClient } from '../lib/query-client'
import * as socket from '../stores/socket'
import { useSigningOut } from './useSigningOut'

vi.mock('../stores/socket', async (importOriginal) => (await import('../../../test/mocked-module')).withMocked(importOriginal<typeof socket>, 'pauseShared', 'reconnectSocket', 'disconnectShared'))

const answersItself = api.defaults.adapter!
const asked: Array<{ dropped: () => boolean; answer: (data: string) => void }> = []

beforeEach(() => {
  vi.clearAllMocks()
  asked.splice(0)
  api.defaults.adapter = (config: InternalAxiosRequestConfig) => new Promise<AxiosResponse>((resolve, reject) => {
    const signal = config.signal as AbortSignal | undefined
    signal?.addEventListener('abort', () => { reject(new CanceledError(undefined, config)) })
    asked.push({ dropped: () => signal?.aborted ?? false, answer: (data) => { resolve({ data, status: 200, statusText: 'OK', headers: {}, config }) } })
  })
})

afterEach(() => { api.defaults.adapter = answersItself })

const onAPage = () => {
  const client = koalaQueryClient()
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  return renderHook(() => ({
    count: useQuery({ queryKey: ['count'], queryFn: () => api.get<string>('/count').then((answer) => answer.data) }),
    signOut: useSigningOut(),
  }), { wrapper }).result
}

describe('ending the session a page is still asking with', () => {
  it('drops what the page is asking before the session ends, and tells the page of no failure', async () => {
    const page = onAPage()
    await waitFor(() => { expect(asked).toHaveLength(1) })
    let droppedFirst: boolean | undefined
    const answer = await act(() => page.current.signOut(async () => { droppedFirst = asked[0]!.dropped(); return 'https://root.test/session/end' }))
    expect(answer).toBe('https://root.test/session/end')
    expect(droppedFirst).toBe(true)
    expect(page.current.count.isError).toBe(false)
    expect(vi.mocked(socket.disconnectShared)).toHaveBeenCalledOnce()
    expect(asked).toHaveLength(1)
  })

  it('asks again for what it dropped when the session could not be ended, since the person is still signed in', async () => {
    const page = onAPage()
    await waitFor(() => { expect(asked).toHaveLength(1) })
    await act(() => expect(page.current.signOut(async () => { throw new Error('Network Error') })).rejects.toThrow('Network Error'))
    await waitFor(() => { expect(asked).toHaveLength(2) })
    expect(asked[1]!.dropped()).toBe(false)
    act(() => { asked[1]!.answer('3 need you') })
    await waitFor(() => { expect(page.current.count.data).toBe('3 need you') })
    expect(vi.mocked(socket.reconnectSocket)).toHaveBeenCalledOnce()
  })
})
