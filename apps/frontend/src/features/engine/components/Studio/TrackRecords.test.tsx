import { describe, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import TrackRecords from './TrackRecords'
import { saysItCouldNotRead } from '../../../../test/read-failed'

vi.mock('../../api/procedures', async (orig) => ({ ...(await orig<typeof import('../../api/procedures')>()), getTrackRecords: vi.fn() }))
const { getTrackRecords } = await import('../../api/procedures')

describe('a procedure\'s track records', () => {
  it('says it could not read them, with Try again, and shows them once Koala answers', async () => {
    vi.mocked(getTrackRecords).mockRejectedValueOnce(new Error('Request failed with status code 502')).mockResolvedValue([])
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TrackRecords procedureId="research" /></QueryClientProvider>)
    await saysItCouldNotRead('track records', 'Request failed with status code 502', () => screen.findByText('No runs yet.'))
  })
})
