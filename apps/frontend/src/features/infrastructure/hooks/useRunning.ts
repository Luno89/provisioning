import { useQuery } from '@tanstack/react-query'
import { getRunning, runningKeys } from '../api/running'
import { unreadOf } from '../../../shared/lib/unread'

export const RUNNING_POLL_MS = 4_000

export function useRunning({ enabled }: { enabled: boolean }) {
  const query = useQuery({ queryKey: runningKeys.view(), queryFn: getRunning, refetchInterval: RUNNING_POLL_MS, enabled })
  return { data: query.data, unread: unreadOf({ 'running work': query }) }
}
