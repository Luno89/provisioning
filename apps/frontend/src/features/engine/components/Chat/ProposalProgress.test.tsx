import { describe, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import ProposalProgress from './ProposalProgress'
import { saysItCouldNotRead } from '../../../../test/read-failed'

vi.mock('@tanstack/react-router', () => ({ Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }))
vi.mock('../../api/actions', async (orig) => ({ ...(await orig<typeof import('../../api/actions')>()), getActionProgress: vi.fn() }))
const { getActionProgress } = await import('../../api/actions')

describe('how an approved change is going', () => {
  it('says it could not read its progress, with Try again, and shows the steps once Koala answers', async () => {
    vi.mocked(getActionProgress).mockRejectedValueOnce(new Error('Request failed with status code 502')).mockResolvedValue({ done: false, steps: [{ label: 'Adding the server', state: 'running' }] } as never)
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ProposalProgress id="a1" /></QueryClientProvider>)
    await saysItCouldNotRead('progress on this change', 'Request failed with status code 502', () => screen.findByText('Adding the server'))
  })
})
