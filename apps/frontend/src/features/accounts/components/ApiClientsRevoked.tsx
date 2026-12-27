import { nothingRead, unreadOf } from '../../../shared/lib/unread'
import ReadFailed from '../../../shared/components/ReadFailed'
import { apiClientsText, useApiClientsRevoked } from '../shared'

export function ApiClientsRevoked() {
  const count = useApiClientsRevoked()
  const unread = unreadOf({ 'count of the API clients this revokes': count })
  const failed = unread && <ReadFailed unread={unread} />
  if (nothingRead(unread)) return failed
  if (!count.data) return <p className="text-xs text-slate-400">Counting the API clients this revokes…</p>
  return <>{failed}<p className="text-xs text-slate-300">{apiClientsText(count.data.revokedApiClients)}</p></>
}
