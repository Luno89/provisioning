import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { useTalkChanges } from './useTalk'
import { KEPT_CHANGED, READ_CHANGED, talkKeys } from '../api/talk'
import { TURN_LOG_CHANNEL } from '../../engine'
import { socketHandlers as handlers } from '../../../test/socket-events'

vi.mock('../../platform/stores/socket', () => import('../../../test/socket-events'))

const listening = () => {
  handlers.clear()
  const client = new QueryClient()
  const invalidated = vi.spyOn(client, 'invalidateQueries')
  renderHook(() => useTalkChanges(), { wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> })
  return () => invalidated.mock.calls.map(([filters]) => filters?.queryKey)
}

const ended = (over: object = {}) => ({ turnId: 'r1', seq: 2, at: 't', events: [{ type: 'run.finished', runId: 'r1', at: 't', outcome: 'ok', ...over }] })

describe('what makes the unread counts read again', () => {
  beforeEach(() => { handlers.clear() })

  it.each([
    ['conversation-message', { conversationId: 'c1' }],
    ['conversation-notice', { conversationId: 'c1' }],
    ['message-changed', { conversationId: 'c1' }],
    [READ_CHANGED, { conversationId: 'c1' }],
    [TURN_LOG_CHANNEL, ended()],
  ])('is %s', async (event, payload) => {
    const read = listening()
    await handlers.get(event)!(payload)
    expect(read()).toEqual([talkKeys.all()])
  })

  it('reads again only what was kept when Koala kept something from a project\'s talk', async () => {
    const read = listening()
    await handlers.get(KEPT_CHANGED)!({ projectId: 'p1' })
    expect(read()).toEqual([talkKeys.kept('p1')])
  })

  it('is not a turn still being written, nor a run beneath it ending', async () => {
    const read = listening()
    await handlers.get(TURN_LOG_CHANNEL)!({ turnId: 'r1', seq: 1, at: 't', events: [{ type: 'content', runId: 'r1', at: 't', nodeId: 'n', delta: 'Hi' }] })
    await handlers.get(TURN_LOG_CHANNEL)!(ended({ runId: 'child' }))
    expect(read()).toEqual([])
  })
})
