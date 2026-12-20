import { unreadOf } from '../../../shared/lib/unread'
import ReadFailed from '../../../shared/components/ReadFailed'
import { apiClientsText, useApiClientsRevoked } from '../shared'

export function ApiClientsRevoked() {
  const count = useApiClientsRevoked()
  const unread = unreadOf({ 'count of the API clients this revokes': count })
  if (unread) return <ReadFailed unread={unread} />
  if (!count.data) return <p className="text-xs text-slate-400">Counting the API clients this revokes…</p>
  return <p className="text-xs text-slate-300">{apiClientsText(count.data.revokedApiClients)}</p>
}
