import { useQueryClient } from '@tanstack/react-query'
import { holdReads, type HeldReads } from '../../../api/client'
import { signOut } from '../lib/sign-out'
import { disconnectShared, pauseShared, reconnectSocket } from '../stores/socket'

export function useSigningOut(): <T>(endSession: () => Promise<T>) => Promise<T> {
  const client = useQueryClient()
  return (endSession) => {
    let held: HeldReads | undefined
    return signOut({
      pause: () => {
        pauseShared()
        held = holdReads()
      },
      resume: () => {
        held?.askAgain()
        reconnectSocket()
      },
      drop: () => {
        disconnectShared()
        void client.cancelQueries()
        held?.drop()
      },
      endSession,
    })
  }
}
