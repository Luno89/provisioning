import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Security } from './Security'
import * as api from '../api'
import * as platformApi from '../../platform/api'
import { useShellStore } from '../../platform/stores/shell'
import { Queried } from '../../../test/queried'
import { refused } from '../../../test/refused'
import { saysItCouldNotRead } from '../../../test/read-failed'
import type { SecurityEventView } from '../types'

vi.mock('../api', async (original) => (await import('../../../test/mocked-module')).withMocked(original<typeof api>, 'getSecurityEvents'))
vi.mock('../../platform/api', async (original) => (await import('../../../test/mocked-module')).withMocked(original<typeof platformApi>, 'accountPagePlace'))

const AT = '2026-12-29T14:03:00.000Z'
const SHOWN = new Date(AT).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const newBrowser: SecurityEventView = { id: 'e2', kind: 'signed-in', at: AT, said: 'Your Koala account was signed in to from a browser it had not been used in before.', address: '203.0.113.4', device: 'Firefox on Linux', place: 'ann@example.com\'s Koala' }
const unlinked: SecurityEventView = { id: 'e1', kind: 'provider-unlinked', at: AT, said: 'GitHub was unlinked from your Koala account, and can no longer sign you in.', by: 'operator' }
const unknown: SecurityEventView = { id: 'e0', kind: 'password-changed', at: AT, said: 'Your Koala password was changed.' }

const show = (managesAccount = true) => {
  useShellStore.getState().setUser({ id: 'bo', email: 'bo@example.com', permissions: { 'manage-own-account': managesAccount } } as never)
  return render(<Security />, { wrapper: Queried })
}

describe('what happened to the security of your account', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('lists each thing with when it was, where from and which Koala, or that whoever runs Koala did it', async () => {
    vi.mocked(api.getSecurityEvents).mockResolvedValue({ events: [newBrowser, unlinked, unknown] })
    show()
    const rows = await screen.findAllByRole('listitem')
    expect(rows.map((row) => row.textContent)).toEqual([
      `${newBrowser.said}${SHOWN} · Firefox on Linux · 203.0.113.4 · ann@example.com's Koala`,
      `${unlinked.said}${SHOWN} · done by whoever runs Koala`,
      `${unknown.said}${SHOWN} · device not known · address not known`,
    ])
    expect(screen.getByText(/emails you about each of these, except sign-ins in a browser you have used before/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull()
  })

  it('shows older ones below when asked, until there are none', async () => {
    vi.mocked(api.getSecurityEvents).mockResolvedValueOnce({ events: [newBrowser], older: 'place-1' }).mockResolvedValueOnce({ events: [unknown] })
    show()
    fireEvent.click(await screen.findByRole('button', { name: 'Show older' }))
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(2))
    expect(vi.mocked(api.getSecurityEvents).mock.calls).toEqual([[undefined], ['place-1']])
    expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull()
  })

  it('says nothing has happened yet, and says why the list could not be read rather than showing none', async () => {
    vi.mocked(api.getSecurityEvents).mockRejectedValueOnce(refused(500, { error: 'the store did not answer' })).mockResolvedValue({ events: [] })
    show()
    await saysItCouldNotRead('security history', 'the store did not answer', () => screen.findByText('Nothing has been recorded yet.'))
  })

  it('on a person\'s Koala points at the page where their account is kept, and asks this Koala for no history', async () => {
    vi.mocked(platformApi.accountPagePlace).mockResolvedValue('https://app.example.com/#/account')
    show(false)
    expect((await screen.findByRole('link', { name: 'Password, two-factor and security history…' })).getAttribute('href')).toBe('https://app.example.com/#/account')
    expect(api.getSecurityEvents).not.toHaveBeenCalled()
  })

  it('says why it could not find that page', async () => {
    vi.mocked(platformApi.accountPagePlace).mockRejectedValueOnce(refused(502, { error: 'no answer' })).mockResolvedValue('https://app.example.com/#/account')
    show(false)
    await saysItCouldNotRead('page of your account', 'no answer', () => screen.findByRole('link'))
  })
})
