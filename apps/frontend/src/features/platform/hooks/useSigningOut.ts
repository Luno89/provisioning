import { useQueryClient } from '@tanstack/react-query'
import { dropReads } from '../../../api/client'
import { heardChange } from '../lib/heard-change'
import { signOut } from '../lib/sign-out'
import { disconnectShared, pauseShared, reconnectSocket } from '../stores/socket'

export function useSigningOut(): <T>(endSession: () => Promise<T>) => Promise<T> {
  const client = useQueryClient()
  return (endSession) => signOut({
    pause: () => {
      pauseShared()
      void client.cancelQueries()
      dropReads()
    },
    resume: () => {
      reconnectSocket()
      void heardChange(client)
    },
    drop: disconnectShared,
    endSession,
  })
}
