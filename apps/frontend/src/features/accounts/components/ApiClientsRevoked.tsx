import { errorMessage } from '../../../api/client'
import { apiClientsText, useApiClientsRevoked } from '../shared'

export function ApiClientsRevoked() {
  const count = useApiClientsRevoked()
  if (count.isError) return <p role="alert" className="text-xs text-amber-300">Could not count the API clients this revokes: {errorMessage(count.error)}</p>
  if (!count.data) return <p className="text-xs text-slate-400">Counting the API clients this revokes…</p>
  return <p className="text-xs text-slate-300">{apiClientsText(count.data.revokedApiClients)}</p>
}
