import { MACHINE_CLUSTER_CHANGED } from '@koala/engine-core/machine-join'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { HOME_CHANGED, getHome, homeKeys } from '../api/home'
import { heardChange, useSocketEvent } from '../../platform'
import { GROVE_CHANGED, READ_CHANGED } from '../../projects'
import { unreadOf, type Unread } from '../../../shared/lib/unread'

export const HOME_POLL_MS = 15_000

const DEPLOYMENT_UPDATED = 'deployment-updated'
const RELEASE_UPDATED = 'odoo-release-updated'
const ALERT_CHANGED = 'monitoring-alert'

export function useHome({ enabled }: { enabled: boolean }) {
  const query = useQuery({ queryKey: homeKeys.view(), queryFn: getHome, refetchInterval: HOME_POLL_MS, enabled })
  return { data: query.data, isPending: query.isPending, unread: unreadOf({ 'list of what needs you': query }), again: () => { void query.refetch() } }
}

export interface NeedsYouCount {
  count: number
  short: boolean
  said: string
  unread: Unread | undefined
}

export function useNeedsYouCount({ enabled }: { enabled: boolean }): NeedsYouCount | undefined {
  const { data, unread } = useHome({ enabled })
  if (!enabled || (!data && !unread)) return undefined
  const count = data?.needsYou.count ?? 0
  const short = (data?.needsYou.unread.length ?? 0) > 0
  const waits = `${count} ${count === 1 ? 'needs' : 'need'} you`
  return { count, short, said: short ? `${waits}, and not everything could be read` : waits, unread }
}

export function useHomeChanges({ enabled }: { enabled: boolean }): void {
  const client = useQueryClient()
  const moved = () => { if (enabled) void heardChange(client, { queryKey: homeKeys.view() }) }
  useSocketEvent(HOME_CHANGED, moved)
  useSocketEvent(GROVE_CHANGED, moved)
  useSocketEvent(MACHINE_CLUSTER_CHANGED, moved)
  useSocketEvent(DEPLOYMENT_UPDATED, moved)
  useSocketEvent(RELEASE_UPDATED, moved)
  useSocketEvent(ALERT_CHANGED, moved)
  useSocketEvent('conversation-message', moved)
  useSocketEvent('message-changed', moved)
  useSocketEvent(READ_CHANGED, moved)
}
