import { reopening } from '@koala/engine-core/reopening'
import { SERVER_CLOSED, tryAgainAfterRefusal } from '@koala/engine-core/socket-again'

export { SERVER_CLOSED, tryAgainAfterRefusal }

export const UNCHECKED_FIRST_MS = 5_000

export const tryAgainAfter = (reason: string): boolean => reason === SERVER_CLOSED

interface Reconnecting {
  connect(): unknown
  on(event: string, listener: (payload?: unknown) => void): unknown
}

export function reconnectsAfterRefusal(socket: Reconnecting): void {
  const wait = reopening(UNCHECKED_FIRST_MS)
  socket.on('connect', () => { wait.reset() })
  socket.on('connect_error', (err) => { if (tryAgainAfterRefusal(err)) wait.later(() => { socket.connect() }) })
}
