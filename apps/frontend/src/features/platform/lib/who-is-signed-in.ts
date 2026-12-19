import { reopening } from '@koala/engine-core/reopening'
import { askedAgain } from './asked-again'

export const WHO_FIRST_MS = 2_000

export interface WhoIsSignedInTold<T> {
  answered(who: T): void
  failed(err: unknown): void
}

export function askWhoIsSignedIn<T>(ask: () => Promise<T>, told: WhoIsSignedInTold<T>): () => void {
  const wait = reopening(WHO_FIRST_MS)
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const asking = (): void => {
    ask().then((who) => { if (!stopped) told.answered(who) }, (err: unknown) => {
      if (stopped) return
      if (askedAgain(err).when === 'never') told.failed(err)
      else timer = wait.later(asking)
    })
  }
  asking()
  return () => {
    stopped = true
    if (timer) clearTimeout(timer)
  }
}
