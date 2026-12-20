import type { QueryClient } from '@tanstack/react-query'
import { heardChange } from './heard-change'

export interface SessionChangedTold<T> {
  signedIn(me: T): void
  signedOut(): void
}

export async function sessionChanged<T>(ask: () => Promise<T | null>, told: SessionChangedTold<T>, client: QueryClient): Promise<void> {
  const me = await ask()
  if (me) told.signedIn(me)
  else told.signedOut()
  await heardChange(client)
}
