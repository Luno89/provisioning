import { useEffect, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { SESSION_CHANGED } from '@koala/engine-core/socket-again'
import { getMe, type SessionUser } from '../api'
import { sessionChanged } from '../lib/session-changed'
import { useSocketEvent } from '../stores/socket'

export interface SessionChangedIntents {
  signedIn(user: SessionUser | null): void
  failed(err: unknown): void
}

export function useSessionChanged(intents: SessionChangedIntents): void {
  const client = useQueryClient()
  const asking = useRef<(() => void) | undefined>(undefined)
  useEffect(() => () => { asking.current?.() }, [])
  useSocketEvent(SESSION_CHANGED, () => {
    asking.current?.()
    asking.current = sessionChanged(getMe, { signedIn: intents.signedIn, signedOut: () => intents.signedIn(null), failed: intents.failed }, client)
  })
}
