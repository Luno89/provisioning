import { useQueryClient } from '@tanstack/react-query'
import { ignore } from '@koala/engine-core/failures'
import { SESSION_CHANGED } from '@koala/engine-core/socket-again'
import { getMe, type SessionUser } from '../api'
import { sessionChanged } from '../lib/session-changed'
import { useSocketEvent } from '../stores/socket'

export function useSessionChanged(setUser: (user: SessionUser | null) => void): void {
  const client = useQueryClient()
  useSocketEvent(SESSION_CHANGED, () => {
    sessionChanged(getMe, { signedIn: setUser, signedOut: () => setUser(null) }, client)
      .catch(ignore('the Koala that said this session changed could not be asked who is signed in just now, so the page keeps what it showed, and each list reads the session again on its next read'))
  })
}
