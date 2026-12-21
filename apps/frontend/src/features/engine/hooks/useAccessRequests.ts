import { useMutation } from '@tanstack/react-query'
import type { AccessRequest } from '@koala/harness-types'
import { accessKeys, dismissAccess, grantAccess, listAccessRequests } from '../../infrastructure'
import { errorMessage } from '../../../api/client'
import { useWaitingList } from './useWaitingList'

export function useAccessRequests(conversationId: string | null | undefined, streaming = false) {
  const id = conversationId ?? ''
  const { items: requests, unread, settled } = useWaitingList<AccessRequest>({
    key: accessKeys.forConversation(id),
    list: () => listAccessRequests(id),
    enabled: Boolean(conversationId),
    streaming,
    settles: accessKeys.all,
    what: 'access requests',
  })
  const grant = useMutation({ mutationFn: (requestId: string) => grantAccess(requestId), onSuccess: settled })
  const dismiss = useMutation({ mutationFn: (requestId: string) => dismissAccess(requestId), onSuccess: settled })
  const failed = grant.error ?? dismiss.error

  return {
    requests,
    unread,
    grant: (requestId: string) => grant.mutate(requestId),
    dismiss: (requestId: string) => dismiss.mutate(requestId),
    busy: grant.isPending || dismiss.isPending,
    error: failed ? errorMessage(failed) || 'That did not go through.' : undefined,
  }
}
