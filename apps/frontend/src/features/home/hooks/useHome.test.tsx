import { MACHINE_CLUSTER_CHANGED } from '@koala/engine-core/machine-join'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getSocket } from '../../platform'
import { useHomeChanges } from './useHome'

function Listening({ enabled }: { enabled: boolean }) {
  useHomeChanges({ enabled })
  return null
}

const listening = (enabled: boolean) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const invalidated = vi.spyOn(client, 'invalidateQueries')
  render(<QueryClientProvider client={client}><Listening enabled={enabled} /></QueryClientProvider>)
  return { readAgain: () => invalidated.mock.calls.filter(([filters]) => JSON.stringify(filters?.queryKey) === JSON.stringify(['home'])).length }
}

const heard = (event: string, payload: unknown): void => {
  for (const [name, listener] of vi.mocked(getSocket().on).mock.calls) if (name === event) (listener as (said: unknown) => void)(payload)
}

describe('what makes Home read again', () => {
  beforeEach(() => { vi.mocked(getSocket().on).mockClear() })

  it.each([
    ['home-changed', { count: 2 }],
    ['grove-changed', undefined],
    [MACHINE_CLUSTER_CHANGED, undefined],
    ['deployment-updated', { id: 'd1' }],
    ['odoo-release-updated', { id: 'r1', projectId: 'p1', state: 'preview' }],
    ['conversation-message', { conversationId: 'c1' }],
    ['message-changed', { conversationId: 'c1' }],
    ['read-changed', { conversationId: 'c1' }],
    ['monitoring-alert', { change: 'fired', episode: { summary: 'books is down' } }],
  ])('is %s', async (event, payload) => {
    const { readAgain } = listening(true)
    heard(event, payload)
    await vi.waitFor(() => expect(readAgain()).toBe(1))
  })

  it('is nothing for someone who has no Home', async () => {
    const { readAgain } = listening(false)
    heard('home-changed', { count: 2 })
    await Promise.resolve()
    expect(readAgain()).toBe(0)
  })
})
