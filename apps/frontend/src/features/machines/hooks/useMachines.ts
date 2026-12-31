import { useQuery } from '@tanstack/react-query'
import { useInfrastructure, type Cluster } from '../../infrastructure'
import { unreadOf } from '../../../shared/lib/unread'
import { listLocalAgentDevices, localAgentKeys, type LocalAgentDevice } from '../api'
import { machineCards, type Measured } from '../lib/machine-cards'

export const MACHINES_POLL_MS = 5000

export function useMachines(clusters: readonly Cluster[]) {
  const devices = useQuery<LocalAgentDevice[]>({ queryKey: localAgentKeys.list(), queryFn: listLocalAgentDevices, refetchInterval: MACHINES_POLL_MS })
  const view = useInfrastructure()
  const measured: Measured = view.isPending ? 'reading' : view.data ? 'read' : 'unread'
  return {
    cards: devices.data ? machineCards(devices.data, clusters, view.data?.monitoring.clusters ?? []) : undefined,
    measured,
    unread: unreadOf({ machines: devices }),
    measuresUnread: unreadOf({ 'machines\' measurements': view }),
  }
}
