import { useState } from 'react'
import { errorMessage } from '../../../api/client'
import { useCan, useShellStore } from '../../platform'
import { dangerPanel, quietButton, useEndOtherSessions } from '../shared'
import { ApiClientsRevoked } from './ApiClientsRevoked'

export function OtherSessions() {
  const managesAccount = useCan()('manage-own-account')
  const pushNotification = useShellStore((s) => s.pushNotification)
  const [asking, setAsking] = useState(false)
  const end = useEndOtherSessions(({ revokedApiClients }) => {
    setAsking(false)
    pushNotification({
      type: 'info',
      message: revokedApiClients > 0
        ? `Every other browser and device signed in as you is signed out, and ${revokedApiClients} API ${revokedApiClients === 1 ? 'client was' : 'clients were'} revoked.`
        : 'Every other browser and device signed in as you is signed out.',
    })
  })
  if (!managesAccount) return null
  return (
    <div className={dangerPanel}>
      <div className="flex items-center justify-between mb-1">
        <h4 className="text-lg font-bold text-white">Signed in elsewhere</h4>
        {!asking && <button type="button" className={quietButton} onClick={() => setAsking(true)}>Sign out everywhere else</button>}
      </div>
      <p className="text-xs text-slate-400">
        Ends every session but this one and revokes your app API clients: other browsers, devices and anyone holding an old session cookie or client secret. Changing your password or two-factor settings does the same.
      </p>
      {asking && (
        <div className="mt-3 space-y-2">
          <ApiClientsRevoked />
          <div className="flex gap-2">
            <button type="button" className={quietButton} disabled={end.isPending} onClick={() => end.mutate()}>{end.isPending ? 'Signing out…' : 'Sign out and revoke'}</button>
            <button type="button" className={quietButton} onClick={() => setAsking(false)}>Cancel</button>
          </div>
        </div>
      )}
      {end.isError && <div className="mt-2 text-sm text-red-300">{errorMessage(end.error)}</div>}
    </div>
  )
}
