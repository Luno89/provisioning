import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import ClusterLogs from './ClusterLogs'
import * as deploymentsApi from '../../apps/api/deployments'

vi.mock('../../apps/api/deployments', async (importOriginal) => ({
  ...(await importOriginal<typeof deploymentsApi>()),
  useInitialLogs: vi.fn(() => ({ data: { content: 'k3s: the cluster started' } })),
}))
vi.mock('../../monitoring', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../monitoring')>()),
  ClusterHealth: ({ clusterId }: { clusterId: string }) => <p data-testid="cluster-health-of">{clusterId}</p>,
}))

const useInitialLogs = vi.mocked(deploymentsApi.useInitialLogs)

const setup = () => {
  const onClose = vi.fn()
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ClusterLogs clusterId="c2" onClose={onClose} />
    </QueryClientProvider>,
  )
  return { onClose, user: userEvent.setup() }
}

beforeEach(() => { vi.clearAllMocks() })

describe('a cluster\'s logs', () => {
  it('open on what setting the cluster up wrote, read for that cluster', () => {
    setup()
    const dialog = screen.getByRole('dialog', { name: 'Execution Tracing' })
    expect(dialog).toHaveTextContent('k3s: the cluster started')
    expect(useInitialLogs).toHaveBeenCalledWith({ type: 'cluster', id: 'c2' }, true)
  })

  it('show the cluster\'s health on asking, and stop reading the log meanwhile', async () => {
    const { user } = setup()
    await user.click(screen.getByRole('button', { name: 'Health' }))
    expect(screen.getByTestId('cluster-health-of')).toHaveTextContent('c2')
    expect(screen.getByRole('dialog', { name: 'Execution Tracing' })).not.toHaveTextContent('k3s: the cluster started')
    expect(useInitialLogs).toHaveBeenLastCalledWith({ type: 'cluster', id: 'c2' }, false)
  })

  it('say the log could not be read, with Try again, rather than that it is still loading', async () => {
    const refetch = vi.fn(async () => undefined)
    useInitialLogs.mockReturnValue({ data: undefined, isError: true, error: new Error('Request failed with status code 502'), refetch } as never)
    const { user } = setup()
    const notice = screen.getByRole('alert')
    expect(notice).toHaveTextContent('Koala could not read its provisioning logs: Request failed with status code 502')
    expect(screen.queryByText('Loading flow...')).toBeNull()
    await user.click(within(notice).getByRole('button', { name: 'Try again' }))
    expect(refetch).toHaveBeenCalled()
  })

  it('close on asking', async () => {
    const { onClose, user } = setup()
    await user.click(screen.getByRole('button', { name: 'Close dashboard' }))
    expect(onClose).toHaveBeenCalled()
  })
})
