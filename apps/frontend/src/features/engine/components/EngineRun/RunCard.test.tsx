import { describe, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import RunCard from './RunCard'
import { emptyRunState } from '../../lib/engine-run-state'
import { saysItCouldNotRead } from '../../../../test/read-failed'

vi.mock('../../api/engine', async (orig) => ({ ...(await orig<typeof import('../../api/engine')>()), listRunEndings: vi.fn() }))
vi.mock('../../api/poisoning', async (orig) => ({ ...(await orig<typeof import('../../api/poisoning')>()), listRunSignals: vi.fn(async () => []) }))
const { listRunEndings } = await import('../../api/engine')

describe('a finished run\'s card', () => {
  it('says it could not read how the run ended rather than showing no ending, and shows it once Try again reads it', async () => {
    vi.mocked(listRunEndings).mockRejectedValueOnce(new Error('Request failed with status code 502')).mockResolvedValue([{ runId: 'run-1', ended: { how: 'failed', reason: 'the model went away', at: 't' } }])
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RunCard run={{ ...emptyRunState('run-1'), finished: true }} /></QueryClientProvider>)
    await saysItCouldNotRead('how the run ended', 'Request failed with status code 502', () => screen.findByText('Failed: the model went away'))
  })
})
