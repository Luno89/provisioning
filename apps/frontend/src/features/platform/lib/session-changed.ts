import type { QueryClient } from '@tanstack/react-query'
import { heardChange } from './heard-change'
import { askWhoIsSignedIn } from './who-is-signed-in'

export interface SessionChangedTold<T> {
  signedIn(me: T): void
  signedOut(): void
  failed(err: unknown): void
}

export function sessionChanged<T>(ask: () => Promise<T | null>, told: SessionChangedTold<T>, client: QueryClient): () => void {
  return askWhoIsSignedIn(ask, {
    answered: (me) => {
      if (me) told.signedIn(me)
      else told.signedOut()
      void heardChange(client)
    },
    failed: (err) => { told.failed(err) },
  })
}
