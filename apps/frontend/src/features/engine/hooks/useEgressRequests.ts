import { useMutation, type QueryKey } from '@tanstack/react-query'
import type { EgressRequest } from '@koala/harness-types'
import { allowEgress, dismissEgress, egressKeys } from '../../infrastructure'
import { errorMessage } from '../../../api/client'
import { useWaitingList } from './useWaitingList'

export function useEgressRequests(key: QueryKey, list: () => Promise<EgressRequest[]>, enabled: boolean, streaming = false) {
  const { items: requests, unread, settled } = useWaitingList({ key, list, enabled, streaming, settles: egressKeys.all, what: 'internet access requests' })
  const allow = useMutation({ mutationFn: (id: string) => allowEgress(id), onSuccess: settled })
  const dismiss = useMutation({ mutationFn: (id: string) => dismissEgress(id), onSuccess: settled })
  const failed = allow.error ?? dismiss.error

  return {
    requests,
    unread,
    allow: (id: string) => allow.mutate(id),
    dismiss: (id: string) => dismiss.mutate(id),
    busy: allow.isPending || dismiss.isPending,
    error: failed ? errorMessage(failed) || 'That did not go through.' : undefined,
  }
}
