import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { UnsentSecurityMail } from './UnsentSecurityMail'
import * as mailApi from '../api/security-mail'
import { Queried } from '../../../test/queried'
import { refused } from '../../../test/refused'
import { saysItCouldNotRead } from '../../../test/read-failed'

vi.mock('../api/security-mail', async (original) => (await import('../../../test/mocked-module')).withMocked(original<typeof mailApi>, 'getUnsentSecurityMail'))

const AT = '2026-12-29T14:03:00.000Z'
const show = () => render(<UnsentSecurityMail />, { wrapper: Queried })

describe('the security emails root could not send, as its operator sees them', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('says who was not told what, why, how often it was tried, and whether it still tries', async () => {
    vi.mocked(mailApi.getUnsentSecurityMail).mockResolvedValue([
      { id: 'm1', to: 'bo@example.com', subject: 'Your Koala password was changed', at: AT, attempts: 3, why: 'connect ECONNREFUSED', trying: true },
      { id: 'm2', to: 'gone@example.com', subject: 'A machine was added to your Koala account', at: AT, attempts: 1, why: '550 no such user', trying: false },
    ])
    show()
    const rows = await screen.findAllByRole('listitem')
    expect(rows.map((row) => row.textContent)).toEqual([
      'bo@example.com was not told "Your Koala password was changed": connect ECONNREFUSED (tried 3 times, still trying)',
      'gone@example.com was not told "A machine was added to your Koala account": 550 no such user (tried once, refused, so not tried again)',
    ])
  })

  it('shows nothing while every one was sent', async () => {
    vi.mocked(mailApi.getUnsentSecurityMail).mockResolvedValue([])
    const { container } = show()
    await waitFor(() => expect(mailApi.getUnsentSecurityMail).toHaveBeenCalled())
    expect(container.textContent).toBe('')
  })

  it('says why it could not read them', async () => {
    vi.mocked(mailApi.getUnsentSecurityMail).mockRejectedValueOnce(refused(500, { error: 'the store did not answer' })).mockResolvedValue([{ id: 'm1', to: 'bo@example.com', subject: 's', at: AT, attempts: 1, why: 'w', trying: true }])
    show()
    await saysItCouldNotRead('unsent security emails', 'the store did not answer', () => screen.findByRole('listitem'))
  })
})
