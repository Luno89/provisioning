import { afterEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { sessionChanged } from './session-changed'
import { WHO_FIRST_MS } from './who-is-signed-in'
import { answered, unanswered } from '../../../test/axios-answers'

const LONG_AFTER_ANY_WAIT_MS = 10 * 60_000

afterEach(() => { vi.useRealTimers() })

const observed = (client: QueryClient, key: string, answers: string[]) => {
  const observer = new QueryObserver<string>(client, { queryKey: [key], queryFn: () => Promise.resolve(answers.shift() ?? 'nothing more') })
  const unsubscribe = observer.subscribe(() => undefined)
  return { observer, unsubscribe }
}

const settled = (client: QueryClient) => new Promise<void>((done) => {
  const look = () => (client.isFetching() === 0 ? done() : setTimeout(look, 5))
  look()
})

const showing = (observer: QueryObserver<string>, data: string) => new Promise<void>((done) => {
  if (observer.getCurrentResult().data === data) return done()
  const stop = observer.subscribe((result) => { if (result.data === data) { stop(); done() } })
})

const watched = () => {
  const shown: unknown[] = []
  let heard = (): void => undefined
  const first = new Promise<void>((resolve) => { heard = resolve })
  const show = (what: unknown): void => { shown.push(what); heard() }
  return { shown, first, told: { signedIn: show, signedOut: () => show('signed out'), failed: (err: unknown) => show({ failed: err }) } }
}

const listingProjects = async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const projects = observed(client, 'projects', ['p1', 'p1 and p2'])
  await settled(client)
  return { client, projects, page: watched() }
}

describe('the browser told its session here changed', () => {
  it('takes who it is signed in as again and reads every list again, so a project it was just added to shows without signing in', async () => {
    const { client, projects, page } = await listingProjects()

    sessionChanged(async () => ({ id: 'bo', email: 'bo@example.com', claims: ['p1', 'p2'] }), page.told, client)
    await page.first
    await showing(projects.observer, 'p1 and p2')

    expect(page.shown).toEqual([{ id: 'bo', email: 'bo@example.com', claims: ['p1', 'p2'] }])
    projects.unsubscribe()
  })

  it('shows the person signed out when the session no longer holds them', async () => {
    const page = watched()
    sessionChanged(async () => null, page.told, new QueryClient())
    await page.first
    expect(page.shown).toEqual(['signed out'])
  })

  it('asks again on the shared backoff while the Koala cannot be reached, and takes the answer once it comes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const page = watched()
    let reachable = false
    const ask = vi.fn(async () => { if (!reachable) throw unanswered(); return { id: 'bo' } })

    sessionChanged(ask, page.told, new QueryClient())
    await vi.advanceTimersByTimeAsync(WHO_FIRST_MS / 2 - 1)
    expect([ask.mock.calls.length, page.shown]).toEqual([1, []])
    reachable = true
    await vi.advanceTimersByTimeAsync(LONG_AFTER_ANY_WAIT_MS)

    expect([ask.mock.calls.length, page.shown]).toEqual([2, [{ id: 'bo' }]])
  })

  it('hands the page why at once when the Koala refused to say who is signed in, keeping the lists as they were', async () => {
    const { client, projects, page } = await listingProjects()
    const failure = answered(500, { error: 'Something went wrong on our side', errorId: 'e-1' })

    sessionChanged(async () => { throw failure }, page.told, client)
    await page.first
    await settled(client)

    expect(page.shown).toEqual([{ failed: failure }])
    expect(projects.observer.getCurrentResult().data).toBe('p1')
    projects.unsubscribe()
  })

  it('stops asking once the page stops listening', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const page = watched()
    const ask = vi.fn(async () => { throw unanswered() })
    const stop = sessionChanged(ask, page.told, new QueryClient())
    await vi.advanceTimersByTimeAsync(0)
    stop()
    await vi.advanceTimersByTimeAsync(LONG_AFTER_ANY_WAIT_MS)
    expect([ask.mock.calls.length, page.shown]).toEqual([1, []])
  })
})
