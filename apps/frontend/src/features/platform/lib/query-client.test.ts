import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MutationObserver, QueryObserver, type QueryClient } from '@tanstack/react-query'
import type { AxiosError } from 'axios'
import { askAgainWhen, koalaQueryClient } from './query-client'
import { answered } from '../../../test/axios-answers'

const giteaDown = () => answered(503, { error: 'Gitea isn\'t answering', dependency: 'gitea', since: '2026-12-19T10:00:00.000Z', reason: 'it refused the connection' })
const minioDown = () => answered(503, { error: 'MinIO isn\'t answering', dependency: 'minio', since: '2026-12-19T10:00:00.000Z', reason: 'it refused the connection' })

const LONG_AFTER_ANY_RETRY_MS = 10 * 60_000

let client: QueryClient
const stops: Array<() => void> = []

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  client = koalaQueryClient()
})

afterEach(() => {
  for (const stop of stops.splice(0)) stop()
  client.clear()
  vi.useRealTimers()
})

function watched(key: string, answer: () => Promise<string>) {
  const asked = vi.fn(answer)
  const observer = new QueryObserver(client, { queryKey: [key], queryFn: asked })
  stops.push(observer.subscribe(() => undefined))
  return { asked, now: () => observer.getCurrentResult() }
}

describe('the app\'s one query client', () => {
  it('shows a refusal at once and never asks it again', async () => {
    const settings = watched('project-settings', async () => { throw answered(409, { error: 'The project is being deleted' }) })
    await vi.advanceTimersByTimeAsync(0)
    expect(settings.now().status).toBe('error')
    expect(settings.now().fetchStatus).toBe('idle')
    await vi.advanceTimersByTimeAsync(LONG_AFTER_ANY_RETRY_MS)
    expect(settings.asked).toHaveBeenCalledOnce()
  })

  it('shows a dependency that is down at once, with its state, and does not ask again on a clock', async () => {
    const files = watched('files', async () => { throw giteaDown() })
    await vi.advanceTimersByTimeAsync(0)
    expect(files.now().status).toBe('error')
    expect((files.now().error as AxiosError<{ error: string }>).response?.data.error).toBe('Gitea isn\'t answering')
    await vi.advanceTimersByTimeAsync(LONG_AFTER_ANY_RETRY_MS)
    expect(files.asked).toHaveBeenCalledOnce()
  })

  it('never sends a failed change again: it is shown for the person to press again', async () => {
    const save = vi.fn(async () => { throw giteaDown() })
    const change = new MutationObserver(client, { mutationFn: save })
    await change.mutate().catch(() => undefined)
    await vi.advanceTimersByTimeAsync(LONG_AFTER_ANY_RETRY_MS)
    expect(save).toHaveBeenCalledOnce()
    expect(change.getCurrentResult().status).toBe('error')
  })
})

describe('asking again when a dependency changes state', () => {
  it('asks again only what waits on the dependency that answers again, once it answers', async () => {
    let giteaAnswers = false
    let minioAnswers = false
    const files = watched('files', async () => { if (!giteaAnswers) throw giteaDown(); return 'the files' })
    const uploads = watched('uploads', async () => { if (!minioAnswers) throw minioDown(); return 'the uploads' })
    const refused = watched('refused', async () => { throw answered(403, { error: 'Only the owner can change this project.' }) })
    await vi.advanceTimersByTimeAsync(0)

    giteaAnswers = true
    minioAnswers = true
    await askAgainWhen(client, { dependency: 'gitea', state: 'down' })
    await vi.advanceTimersByTimeAsync(0)
    expect(files.asked).toHaveBeenCalledOnce()

    await askAgainWhen(client, { dependency: 'gitea', state: 'answering' })
    await vi.advanceTimersByTimeAsync(0)
    expect(files.asked).toHaveBeenCalledTimes(2)
    expect(files.now().data).toBe('the files')
    expect(uploads.asked).toHaveBeenCalledOnce()
    expect(uploads.now().status).toBe('error')
    expect(refused.asked).toHaveBeenCalledOnce()
  })
})
