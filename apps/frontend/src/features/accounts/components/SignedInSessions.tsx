import { unreadOf } from '../../../shared/lib/unread'
import ReadFailed from '../../../shared/components/ReadFailed'
import { dangerPanel, useSessions } from '../shared'
import { sessionLine } from '../lib/sessions'

export function SignedInSessions() {
  const sessions = useSessions()
  const unread = unreadOf({ 'signed-in sessions': sessions })
  return (
    <div className={dangerPanel}>
      <h4 className="text-lg font-bold text-white mb-1">Signed-in sessions</h4>
      <p className="text-xs text-slate-400 mb-3">Every browser signed in as you here, with the address it signed in from, so you can spot one you do not recognise.</p>
      {unread && <ReadFailed unread={unread} />}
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
