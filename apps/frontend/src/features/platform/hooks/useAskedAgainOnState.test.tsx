import { afterEach, describe, expect, it, vi } from 'vitest'
import { QueryClientProvider, QueryObserver, type QueryClient } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { DEPENDENCY_CHANGED } from '@koala/engine-core/socket-again'
import { useAskedAgainOnState } from './useAskedAgainOnState'
import { koalaQueryClient } from '../lib/query-client'
import { answered } from '../../../test/axios-answers'
import { reconnectedListeners, socketHandlers } from '../../../test/socket-events'

vi.mock('../stores/socket', () => import('../../../test/socket-events'))

const giteaDown = () => answered(503, { error: 'Gitea isn\'t answering', dependency: 'gitea', since: '2026-12-19T10:00:00.000Z', reason: 'it refused the connection' })
const minioDown = () => answered(503, { error: 'MinIO isn\'t answering', dependency: 'minio', since: '2026-12-19T10:00:00.000Z', reason: 'it refused the connection' })
const refusal = () => answered(403, { error: 'Only the owner can change this project.' })

const stops: Array<() => void> = []
afterEach(() => { for (const stop of stops.splice(0)) stop() })

function failing(client: QueryClient, key: string, failure: () => unknown) {
  const asked = vi.fn(async (): Promise<string> => { throw failure() })
  const observer = new QueryObserver(client, { queryKey: [key], queryFn: asked })
  stops.push(observer.subscribe(() => undefined))
  return { asked, now: () => observer.getCurrentResult() }
}

function onAPage() {
  const client = koalaQueryClient()
  const files = failing(client, 'files', giteaDown)
  const uploads = failing(client, 'uploads', minioDown)
  const settings = failing(client, 'settings', refusal)
  const { unmount } = renderHook(() => useAskedAgainOnState(), { wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> })
  stops.push(unmount)
  return { files, uploads, settings }
}

const allShown = async (...queries: Array<ReturnType<typeof failing>>) => {
  await waitFor(() => { for (const query of queries) expect(query.now().status).toBe('error') })
}

describe('a page that asks again when what failed changes state', () => {
  it('asks again only what waited on the dependency the backend says answers again, never a refusal', async () => {
    const { files, uploads, settings } = onAPage()
    await allShown(files, uploads, settings)

    socketHandlers.get(DEPENDENCY_CHANGED)!({ dependency: 'gitea', state: 'answering' })

    await waitFor(() => { expect(files.asked).toHaveBeenCalledTimes(2) })
    await waitFor(() => { expect(files.now().fetchStatus).toBe('idle') })
    expect(uploads.asked).toHaveBeenCalledOnce()
    expect(settings.asked).toHaveBeenCalledOnce()
  })

  it('asks nothing again when the dependency is said to be down', async () => {
    const { files, uploads, settings } = onAPage()
    await allShown(files, uploads, settings)

    socketHandlers.get(DEPENDENCY_CHANGED)!({ dependency: 'gitea', state: 'down' })
    socketHandlers.get(DEPENDENCY_CHANGED)!({ dependency: 'minio', state: 'answering' })

    await waitFor(() => { expect(uploads.asked).toHaveBeenCalledTimes(2) })
    expect(files.asked).toHaveBeenCalledOnce()
    expect(settings.asked).toHaveBeenCalledOnce()
  })

  it('asks everything again once the socket reconnects, as anything may have changed while it was away', async () => {
    const { files, uploads, settings } = onAPage()
    await allShown(files, uploads, settings)

    for (const listener of reconnectedListeners) listener()

    await waitFor(() => {
      expect(files.asked).toHaveBeenCalledTimes(2)
      expect(uploads.asked).toHaveBeenCalledTimes(2)
      expect(settings.asked).toHaveBeenCalledTimes(2)
    })
  })
})
