import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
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
    vi.mocked(mailApi.getUnsentSecurityMail).mockResolvedValue({ unrecorded: [], unsent: [
      { id: 'm1', to: 'bo@example.com', subject: 'Your Koala password was changed', at: AT, attempts: 3, why: 'connect ECONNREFUSED', trying: true },
      { id: 'm2', to: 'gone@example.com', subject: 'A machine was added to your Koala account', at: AT, attempts: 1, why: '550 no such user', trying: false },
    ] })
    show()
    const rows = await screen.findAllByRole('listitem')
    expect(rows.map((row) => row.textContent)).toEqual([
      'bo@example.com was not told "Your Koala password was changed": connect ECONNREFUSED (tried 3 times, still trying)',
      'gone@example.com was not told "A machine was added to your Koala account": 550 no such user (tried once, refused, so not tried again)',
    ])
    expect(screen.queryByRole('region', { name: 'Security events not written down yet' })).toBeNull()
  })

  it('says what happened to whose account and could not be written down yet, why, whether they were emailed, and when a restart of root would lose it', async () => {
    const owed = { at: AT, lastTriedAt: AT, subject: 'Your Koala account is locked to other browsers' }
    vi.mocked(mailApi.getUnsentSecurityMail).mockResolvedValue({ unsent: [], unrecorded: [
      { ...owed, id: 'e1', person: 'bo@example.com', attempts: 2, why: 'the database is full', alreadyMailed: false },
      { ...owed, id: 'e2', person: 'cy@example.com', attempts: 1, why: 'the database is full', alreadyMailed: true, lostOnRestart: 'ENOSPC: no space left on device' },
    ] })
    show()
    const listed = await screen.findByRole('region', { name: 'Security events not written down yet' })
    expect(within(listed).getAllByRole('listitem').map((row) => row.textContent)).toEqual([
      'bo@example.com, "Your Koala account is locked to other browsers": the database is full (tried 2 times, still trying). They were not emailed about it yet.',
      'cy@example.com, "Your Koala account is locked to other browsers": the database is full (tried once, still trying). It could not be kept on root\'s disk either (ENOSPC: no space left on device), so restarting root now would lose it.',
    ])
    expect(screen.queryByRole('region', { name: 'Security emails not sent' })).toBeNull()
  })

  it('shows nothing while every one was sent', async () => {
    vi.mocked(mailApi.getUnsentSecurityMail).mockResolvedValue({ unsent: [], unrecorded: [] })
    const { container } = show()
    await waitFor(() => expect(mailApi.getUnsentSecurityMail).toHaveBeenCalled())
    expect(container.textContent).toBe('')
  })

  it('says why it could not read them', async () => {
    vi.mocked(mailApi.getUnsentSecurityMail).mockRejectedValueOnce(refused(500, { error: 'the store did not answer' })).mockResolvedValue({ unrecorded: [], unsent: [{ id: 'm1', to: 'bo@example.com', subject: 's', at: AT, attempts: 1, why: 'w', trying: true }] })
    show()
    await saysItCouldNotRead('unsent security emails', 'the store did not answer', () => screen.findByRole('listitem'))
  })
})
