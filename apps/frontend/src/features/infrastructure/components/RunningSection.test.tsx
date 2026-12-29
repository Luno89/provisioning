import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import RunningSection from './RunningSection'
import * as runningApi from '../api/running'
import { saysItCouldNotRead } from '../../../test/read-failed'

vi.mock('../api/running', async (orig) => ({
  ...(await orig<typeof runningApi>()),
  getRunning: vi.fn(),
  cancelRunning: vi.fn(async () => undefined),
}))

const show = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <RunningSection />
  </QueryClientProvider>,
)

const refused = (error: string) => Object.assign(new Error('Request failed with status code 503'), { response: { status: 503, data: { error } } })

const since = new Date(Date.now() - 5 * 60_000).toISOString()

describe('the Running section', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(runningApi.getRunning).mockResolvedValue({
      items: [
        { workflowId: 'check-run-b1', kind: 'bench', title: 'The bench, checking Koala: 14 of 22 checks', since, opens: { kind: 'checks', id: 'b1' }, cancel: { via: 'check' } },
        { workflowId: 'run-r1', kind: 'chat', title: 'Koala answering in "Labels"', since, opens: { kind: 'chat', id: 'c1' }, cancel: { via: 'run' }, asking: ['call-1'] },
        { workflowId: 'delete-project-p1', kind: 'removal', title: 'Deleting the project Shop', since, opens: { kind: 'temporal' }, cancel: { via: 'none', why: 'deleting cannot be stopped part way' } },
      ],
      bench: { paused: false },
      keeper: { paused: true, held: 2 },
    })
  })

  it('lists what runs with where it opens, what it waits on, and cancels one only after a confirm', async () => {
    show()
    expect(await screen.findByRole('link', { name: 'The bench, checking Koala: 14 of 22 checks' })).toHaveAttribute('href', '#/agents')
    expect(screen.getByRole('link', { name: 'Koala answering in "Labels"' })).toHaveAttribute('href', '#/chat/c1')
    expect(screen.getByText(/waits for you to allow a call/)).toBeInTheDocument()
    expect(screen.getByText('It cannot be cancelled: deleting cannot be stopped part way.')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /Cancel/ })).toHaveLength(2)

    fireEvent.click(screen.getAllByRole('button', { name: /Cancel/ })[0]!)
    expect(runningApi.cancelRunning).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Yes, cancel it' }))
    await waitFor(() => expect(runningApi.cancelRunning).toHaveBeenCalledWith('check-run-b1'))
  })

  it('leaves pausing the checks and memory keeping to Agents, and says so with the way there', async () => {
    show()
    await screen.findByRole('link', { name: 'The bench, checking Koala: 14 of 22 checks' })
    expect(screen.queryByRole('button', { name: /Pause|Resume/ })).toBeNull()
    expect(screen.queryByText('Background work')).toBeNull()
    expect(screen.getByRole('link', { name: 'Agents' })).toHaveAttribute('href', '#/agents')
  })

  it('says why what runs could not be read, rather than that nothing runs, and shows it once Try again reads it', async () => {
    vi.mocked(runningApi.getRunning).mockRejectedValueOnce(refused('Temporal is not answering since 09:14: connection refused')).mockResolvedValue({ items: [], bench: { paused: false }, keeper: { paused: false, held: 0 } })
    show()
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.queryByText('Nothing is running.')).toBeNull()
    await saysItCouldNotRead('running work', 'Temporal is not answering since 09:14: connection refused', () => screen.findByText('Nothing is running.'))
  })

  it('says why a run could not be cancelled', async () => {
    vi.mocked(runningApi.cancelRunning).mockRejectedValueOnce(refused('it is not yours to cancel'))
    show()
    fireEvent.click((await screen.findAllByRole('button', { name: /Cancel/ }))[1]!)
    fireEvent.click(screen.getByRole('button', { name: 'Yes, cancel it' }))
    expect(await screen.findByText('it is not yours to cancel')).toBeInTheDocument()
    expect(screen.queryByText(/Cancelling — it runs its own ending/)).toBeNull()
  })

  it('says when nothing runs', async () => {
    vi.mocked(runningApi.getRunning).mockResolvedValue({ items: [], bench: { paused: false }, keeper: { paused: false, held: 0 } })
    show()
    expect(await screen.findByText('Nothing is running.')).toBeInTheDocument()
  })
})
