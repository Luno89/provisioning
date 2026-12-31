import { describe, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { VllmToolCalling } from './VllmToolCalling'
import { api } from '../../../api/client'
import { saysItCouldNotRead } from '../../../test/read-failed'

vi.mock('../../../api/client', async (importOriginal) => (await import('../../../test/mocked-api')).mockedApi(importOriginal, 'get'))

describe('picking a tool call parser when Koala cannot list them', () => {
  it('says it could not read the parsers it knows with Try again, and offers them once it reads them', async () => {
    vi.mocked(api.get).mockRejectedValueOnce(new Error('Request failed with status code 500')).mockResolvedValue({ data: [{ parser: 'hermes', label: 'Hermes' }] })
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <VllmToolCalling idPrefix="t" calling={{ enabled: true, parser: '', sourceLabel: 'picked by you' }} enabled picked="" onChange={() => undefined} />
      </QueryClientProvider>,
    )
    await saysItCouldNotRead('tool call parsers', 'Request failed with status code 500', () => screen.findByRole('option', { name: 'hermes — Hermes' }))
  })
})
