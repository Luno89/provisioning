import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { SignedInSessions } from './SignedInSessions'
import * as api from '../api'
import { refused } from '../../../test/refused'
import { saysItCouldNotRead } from '../../../test/read-failed'

vi.mock('../api', async (original) => ({ ...(await original<typeof import('../api')>()), listSessions: vi.fn() }))

const HOUR = 60 * 60 * 1000

const show = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><SignedInSessions /></QueryClientProvider>)

describe('the sessions signed in as you', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('names each one by its browser, the address it signed in from and how long ago, marking this one, and says when an address was not recorded', async () => {
    vi.mocked(api.listSessions).mockResolvedValue([
      { current: true, address: '203.0.113.4', device: 'Firefox on Linux', signedInAt: Date.now() - 2 * HOUR },
      { current: false, address: '192.0.2.8', device: 'Chrome on Mac', signedInAt: Date.now() - 3 * 24 * HOUR },
      { current: false, address: null, device: null, signedInAt: null },
    ])
    show()
    const rows = await screen.findAllByRole('listitem')
    expect(rows.map((row) => row.textContent)).toEqual([
      'Firefox on Linux · 203.0.113.4 · signed in 2h ago · this browser',
      'Chrome on Mac · 192.0.2.8 · signed in 3d ago',
      'A browser · address not recorded',
    ])
  })

  it('says why the sessions could not be listed, and lists them once Try again reads them', async () => {
    vi.mocked(api.listSessions).mockRejectedValueOnce(refused(401, { error: 'This sign-in has expired; sign in again' })).mockResolvedValue([{ current: true, address: '203.0.113.4', device: 'Firefox on Linux', signedInAt: Date.now() - 2 * HOUR }])
    show()
    await saysItCouldNotRead('signed-in sessions', 'This sign-in has expired; sign in again', () => screen.findByText(/Firefox on Linux/))
  })
})
