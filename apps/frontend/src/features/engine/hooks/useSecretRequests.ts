import { useMutation, type QueryKey } from '@tanstack/react-query'
import type { SecretRequest } from '@koala/harness-types'
import { dismissSecretRequest, secretRequestKeys, submitSecret } from '../../projects'
import { errorMessage } from '../../../api/client'
import { useWaitingList } from './useWaitingList'

export function useSecretRequests(key: QueryKey, list: () => Promise<SecretRequest[]>, enabled: boolean, streaming = false) {
  const { items: requests, unread, settled } = useWaitingList({ key, list, enabled, streaming, settles: secretRequestKeys.all, what: 'secret requests' })
  const submit = useMutation({
    mutationFn: ({ id, value }: { id: string; value: string }) => submitSecret(id, value),
    onSuccess: settled,
    gcTime: 0,
  })
  const dismiss = useMutation({ mutationFn: (id: string) => dismissSecretRequest(id), onSuccess: settled })

  return {
    requests,
    unread,
    submit: (id: string, value: string, done: () => void) => submit.mutate({ id, value }, { onSuccess: done }),
    dismiss: (id: string) => dismiss.mutate(id),
    busy: submit.isPending || dismiss.isPending,
    error: submit.error || dismiss.error ? errorMessage(submit.error ?? dismiss.error) || 'That did not go through.' : undefined,
  }
}
