import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { OtherSessions } from './OtherSessions'
import { useShellStore } from '../../platform'
import { api } from '../../../api/client'
import { refused } from '../../../test/refused'

vi.mock('../../../api/client', async (original) => ({ ...(await original<typeof import('../../../api/client')>()), api: { get: vi.fn(), post: vi.fn() } }))

const root = vi.mocked(api)
const ended = () => root.post.mock.calls.filter(([url]) => url === '/auth/sessions/end-others')

const show = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><OtherSessions /></QueryClientProvider>)

describe('signing out everywhere else', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    root.get.mockImplementation(async (url: string) => (url === '/auth/api-clients' ? { data: { revokedApiClients: 2 } } : Promise.reject(new Error(`nothing answers ${url} here`))))
    root.post.mockImplementation(async (url: string) => (url === '/auth/sessions/end-others' ? { data: { ended: true, revokedApiClients: 2 } } : Promise.reject(new Error(`nothing answers ${url} here`))))
    useShellStore.setState({ user: { id: 'u1', email: 'a@b.c', permissions: { 'manage-own-account': true } } as never })
  })

  it('ends every other session when asked, and says so', async () => {
    const pushed = vi.spyOn(useShellStore.getState(), 'pushNotification')
    show()
    fireEvent.click(screen.getByRole('button', { name: 'Sign out everywhere else' }))
    expect(await screen.findByText('This revokes 2 API clients.')).toBeInTheDocument()
    expect(ended()).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Sign out and revoke' }))
    await waitFor(() => expect(ended()).toHaveLength(1))
    await waitFor(() => expect(pushed.mock.calls.map(([notice]) => notice.message).join('\n')).toContain('2 API clients were revoked'))
  })

  it('says why the other sessions were not ended', async () => {
    root.post.mockRejectedValueOnce(refused(401, { error: 'This sign-in has expired; sign in again' }))
    const pushed = vi.spyOn(useShellStore.getState(), 'pushNotification')
    show()
    fireEvent.click(screen.getByRole('button', { name: 'Sign out everywhere else' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out and revoke' }))
    expect(await screen.findByText('This sign-in has expired; sign in again')).toBeInTheDocument()
    expect(pushed.mock.calls.map(([notice]) => notice.message).join('\n')).not.toContain('signed out')
  })

  it('says so when the count could not be had, never a number', async () => {
    root.get.mockRejectedValueOnce(refused(503, { error: 'root cannot count them' }))
    show()
    fireEvent.click(screen.getByRole('button', { name: 'Sign out everywhere else' }))
    expect(await screen.findByText(/root cannot count them/)).toBeInTheDocument()
    expect(screen.queryByText(/API clients?\./)).toBeNull()
  })

  it('ends nothing when the person cancels, and offers it again', async () => {
    show()
    fireEvent.click(screen.getByRole('button', { name: 'Sign out everywhere else' }))
    expect(await screen.findByText('This revokes 2 API clients.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('button', { name: 'Sign out and revoke' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Sign out everywhere else' })).toBeInTheDocument()
    expect(ended()).toEqual([])
  })

  it('is not offered on an instance, whose sessions come from root', () => {
    useShellStore.setState({ user: { id: 'u1', email: 'a@b.c', permissions: { 'manage-own-account': false } } as never })
    show()
    expect(screen.queryByRole('button', { name: 'Sign out everywhere else' })).toBeNull()
  })
})
