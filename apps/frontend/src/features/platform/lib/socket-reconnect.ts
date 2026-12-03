import { SERVER_CLOSED, tryAgainAfterRefusal } from '@koala/engine-core/socket-again'

export { SERVER_CLOSED, tryAgainAfterRefusal }

export const UNCHECKED_RETRY_MS = 5_000

export const tryAgainAfter = (reason: string): boolean => reason === SERVER_CLOSED
