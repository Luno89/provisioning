import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { OtherSessions } from './OtherSessions'
import { useShellStore } from '../../platform'
import * as api from '../api'
import { refused } from '../../../test/refused'

vi.mock('../api', async (original) => ({ ...(await original<typeof import('../api')>()), endOtherSessions: vi.fn(async () => ({ revokedApiClients: 2 })), getApiClientsRevoked: vi.fn(async () => ({ revokedApiClients: 2 })) }))

const show = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><OtherSessions /></QueryClientProvider>)

describe('signing out everywhere else', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useShellStore.setState({ user: { id: 'u1', email: 'a@b.c', permissions: { 'manage-own-account': true } } as never })
  })

  it('ends every other session when asked, and says so', async () => {
    const pushed = vi.spyOn(useShellStore.getState(), 'pushNotification')
    show()
    fireEvent.click(screen.getByRole('button', { name: 'Sign out everywhere else' }))
    expect(await screen.findByText('This revokes 2 API clients.')).toBeInTheDocument()
    expect(api.endOtherSessions).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Sign out and revoke' }))
    await waitFor(() => expect(api.endOtherSessions).toHaveBeenCalledOnce())
    await waitFor(() => expect(pushed.mock.calls.map(([notice]) => notice.message).join('\n')).toContain('2 API clients were revoked'))
  })

  it('says why the other sessions were not ended', async () => {
    vi.mocked(api.endOtherSessions).mockRejectedValueOnce(refused(401, { error: 'This sign-in has expired; sign in again' }))
    const pushed = vi.spyOn(useShellStore.getState(), 'pushNotification')
    show()
    fireEvent.click(screen.getByRole('button', { name: 'Sign out everywhere else' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out and revoke' }))
    expect(await screen.findByText('This sign-in has expired; sign in again')).toBeInTheDocument()
    expect(pushed.mock.calls.map(([notice]) => notice.message).join('\n')).not.toContain('signed out')
  })

  it('says so when the count could not be had, never a number', async () => {
    vi.mocked(api.getApiClientsRevoked).mockRejectedValueOnce(refused(503, { error: 'root cannot count them' }))
    show()
    fireEvent.click(screen.getByRole('button', { name: 'Sign out everywhere else' }))
    expect(await screen.findByText(/root cannot count them/)).toBeInTheDocument()
    expect(screen.queryByText(/API clients?\./)).toBeNull()
  })

  it('is not offered on an instance, whose sessions come from root', () => {
    useShellStore.setState({ user: { id: 'u1', email: 'a@b.c', permissions: { 'manage-own-account': false } } as never })
    show()
    expect(screen.queryByRole('button', { name: 'Sign out everywhere else' })).toBeNull()
  })
})
