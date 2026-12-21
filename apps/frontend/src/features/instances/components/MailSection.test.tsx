import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MailSection } from './MailSection'
import { api } from '../../../api/client'
import { saysItCouldNotRead } from '../../../test/read-failed'

vi.mock('../../../api/client', async (importOriginal) => (await import('../../../test/mocked-api')).mockedApi(importOriginal, 'get', 'post'))

const show = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MailSection /></QueryClientProvider>)

const report = {
  check: { domain: 'koala.dev', host: 'mail.koala.dev', ip: '203.0.113.7', checkedAt: '2026-12-01T10:00:00.000Z' },
  lines: [{ mark: 'ok', said: 'mail.koala.dev points at 203.0.113.7 and back.' }],
  problems: [],
}

describe('root\'s mail, for root\'s operator', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('says it could not read the mail report rather than that it was not checked, and shows it once Try again reads it', async () => {
    vi.mocked(api.get).mockRejectedValueOnce(new Error('Request failed with status code 500')).mockResolvedValue({ data: { report, checking: false } })
    show()
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.queryByText('Not checked yet')).toBeNull()
    await saysItCouldNotRead('mail report', 'Request failed with status code 500', () => screen.findByText('mail.koala.dev points at 203.0.113.7 and back.'))
  })
})
