import { useMutation, type QueryKey } from '@tanstack/react-query'
import type { ActionProposal } from '@koala/harness-types'
import { actionKeys, applyAction, rejectAction } from '../api/actions'
import { errorMessage } from '../../../api/client'
import { useWaitingList } from './useWaitingList'

export function useActionProposals(key: QueryKey, list: () => Promise<ActionProposal[]>, enabled: boolean, streaming = false) {
  const { items: proposals, unread, settled } = useWaitingList({ key, list, enabled, streaming, settles: actionKeys.all, what: 'proposed changes' })
  const apply = useMutation({ mutationFn: (id: string) => applyAction(id), onSettled: settled })
  const reject = useMutation({ mutationFn: (id: string) => rejectAction(id), onSettled: settled })
  const failed = apply.error ?? reject.error

  return {
    proposals,
    unread,
    apply: (id: string) => apply.mutate(id),
    reject: (id: string) => reject.mutate(id),
    busy: apply.isPending || reject.isPending,
    error: failed ? errorMessage(failed) || 'That did not go through.' : undefined,
  }
}
