import { failureOf } from '@koala/engine-core/failures'

export type AskedAgain =
  | { when: 'never' }
  | { when: 'dependency-answers'; dependency: string }
  | { when: 'connection-returns' }

interface Answered {
  response?: { status?: unknown; data?: { dependency?: unknown } }
}

export function askedAgain(err: unknown): AskedAgain {
  if (failureOf(err).kind === 'final') return { when: 'never' }
  const response = (err as Answered | undefined)?.response
  if (response === undefined) return { when: 'connection-returns' }
  const dependency = response.data?.dependency
  if (response.status === 503 && typeof dependency === 'string') return { when: 'dependency-answers', dependency }
  return { when: 'never' }
}
