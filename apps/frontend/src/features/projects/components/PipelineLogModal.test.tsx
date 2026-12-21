import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import PipelineLogModal from './PipelineLogModal'
import { saysItCouldNotRead } from '../../../test/read-failed'

vi.mock('../../platform', async (orig) => ({ ...(await orig<typeof import('../../platform')>()), useLogSocket: vi.fn() }))
vi.mock('../api/projects', async (orig) => ({ ...(await orig<typeof import('../api/projects')>()), getPipelineLog: vi.fn() }))
const { getPipelineLog } = await import('../api/projects')

describe('a build\'s log', () => {
  it('says it could not read the log rather than connecting for ever, and shows it once Koala answers', async () => {
    vi.mocked(getPipelineLog).mockRejectedValueOnce(new Error('Request failed with status code 502')).mockResolvedValue({ content: 'Step 1/4 : FROM node' } as never)
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><PipelineLogModal runId="run-1" onClose={() => undefined} /></QueryClientProvider>)
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.queryByText(/Connecting to build log stream/)).toBeNull()
    await saysItCouldNotRead('build log', 'Request failed with status code 502', () => screen.findByText(/Step 1\/4/))
  })
})
