import { describe, expect, it } from 'vitest'
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { sessionChanged } from './session-changed'

const observed = (client: QueryClient, key: string, answers: string[]) => {
  const observer = new QueryObserver<string>(client, { queryKey: [key], queryFn: () => Promise.resolve(answers.shift() ?? 'nothing more') })
  const unsubscribe = observer.subscribe(() => undefined)
  return { observer, unsubscribe }
}

const settled = (client: QueryClient) => new Promise<void>((done) => {
  const look = () => (client.isFetching() === 0 ? done() : setTimeout(look, 5))
  look()
})

describe('the browser told its session here changed', () => {
  it('takes who it is signed in as again and reads every list again, so a project it was just added to shows without signing in', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const projects = observed(client, 'projects', ['p1', 'p1 and p2'])
    await settled(client)
    const shown: unknown[] = []

    await sessionChanged(async () => ({ id: 'bo', email: 'bo@example.com', claims: ['p1', 'p2'] }), { signedIn: (me) => shown.push(me), signedOut: () => shown.push('signed out') }, client)
    await settled(client)

    expect(shown).toEqual([{ id: 'bo', email: 'bo@example.com', claims: ['p1', 'p2'] }])
    expect(projects.observer.getCurrentResult().data).toBe('p1 and p2')
    projects.unsubscribe()
  })

  it('shows the person signed out when the session no longer holds them', async () => {
    const client = new QueryClient()
    const shown: unknown[] = []
    await sessionChanged(async () => null, { signedIn: (me) => shown.push(me), signedOut: () => shown.push('signed out') }, client)
    expect(shown).toEqual(['signed out'])
  })
})
