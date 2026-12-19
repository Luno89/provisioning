import { QueryClient } from '@tanstack/react-query'
import type { DependencyChanged } from '@koala/engine-core/socket-again'
import { askedAgain } from './asked-again'
import { heardChange } from './heard-change'

export const koalaQueryClient = (): QueryClient =>
  new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })

const waitsOn = (error: unknown, dependency: string): boolean => {
  const again = askedAgain(error)
  return again.when === 'dependency-answers' && again.dependency === dependency
}

export async function askAgainWhen(client: QueryClient, changed: DependencyChanged): Promise<void> {
  if (changed.state !== 'answering') return
  await heardChange(client, { predicate: (query) => query.state.status === 'error' && waitsOn(query.state.error, changed.dependency) })
}
