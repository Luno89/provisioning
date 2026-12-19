import { ignore } from '@koala/engine-core/failures'

const KEY = 'koala.pending-join'

export interface PendingJoin {
  code: string
  email: string
}

export function rememberJoin(join: PendingJoin): void {
  window.localStorage.setItem(KEY, JSON.stringify(join))
}

const notKept = ignore('something other than this page wrote the kept invite; with none kept, the person opens the emailed link again')

const parsed = (text: string | null): unknown => {
  if (text === null) return undefined
  try {
    return JSON.parse(text)
  } catch (failure) {
    return notKept(failure)
  }
}

export function pendingJoin(): PendingJoin | undefined {
  const held = parsed(window.localStorage.getItem(KEY)) as Partial<PendingJoin> | undefined
  return held && typeof held.code === 'string' && typeof held.email === 'string' ? { code: held.code, email: held.email } : undefined
}

export function forgetJoin(): void {
  window.localStorage.removeItem(KEY)
}
