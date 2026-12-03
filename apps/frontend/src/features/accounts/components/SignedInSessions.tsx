import { errorMessage } from '../../../api/client'
import { dangerPanel, useSessions } from '../shared'
import { sessionLine } from '../lib/sessions'

export function SignedInSessions() {
  const sessions = useSessions()
  return (
    <div className={dangerPanel}>
      <h4 className="text-lg font-bold text-white mb-1">Signed-in sessions</h4>
      <p className="text-xs text-slate-400 mb-3">Every browser signed in as you here, with the address it signed in from, so you can spot one you do not recognise.</p>
      {sessions.isError && <div className="text-sm text-red-300">{errorMessage(sessions.error)}</div>}
      {sessions.data && (
        <ul className="space-y-1 text-sm text-slate-300">
          {sessions.data.map((session, index) => (
            <li key={index}>
              {sessionLine(session)}
              {session.current && <span className="text-emerald-300"> · this browser</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
