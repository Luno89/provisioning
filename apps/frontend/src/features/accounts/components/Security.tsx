import { unreadOf } from '../../../shared/lib/unread'
import ReadFailed from '../../../shared/components/ReadFailed'
import { safeHref } from '../../../shared/lib/safe-href'
import { useCan } from '../../platform'
import type { SecurityEventView } from '../types'
import { dangerPanel, quietButton, useAccountPagePlace, useSecurityEvents } from '../shared'

const when = (at: string): string => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

const whereFrom = (event: SecurityEventView): string[] =>
  (event.by === 'operator' ? ['done by whoever runs Koala'] : [event.device ?? 'device not known', event.address ?? 'address not known'])

function History() {
  const history = useSecurityEvents(true)
  const unread = unreadOf({ 'security history': history })
  const events = history.data?.pages.flatMap((page) => page.events)
  return (
    <div className={dangerPanel} data-testid="security">
      <h4 className="text-lg font-bold text-white mb-1">Security</h4>
      <p className="text-xs text-slate-400 mb-3">
        Every sign-in to your account, and every change to how it is signed in to or to your machines. Koala always emails you about each of these, except sign-ins in a browser you have used before.
      </p>
      {unread && <ReadFailed unread={unread} />}
      {events?.length === 0 && <p className="text-sm text-slate-400">Nothing has been recorded yet.</p>}
      {events && events.length > 0 && (
        <ul className="space-y-2 text-sm text-slate-300">
          {events.map((event) => (
            <li key={event.id}>
              <div>{event.said}</div>
              <div className="text-xs text-slate-500">{[when(event.at), ...whereFrom(event), ...(event.place ? [event.place] : [])].join(' · ')}</div>
            </li>
          ))}
        </ul>
      )}
      {history.hasNextPage && (
        <button type="button" className={`${quietButton} mt-3`} disabled={history.isFetchingNextPage} onClick={() => void history.fetchNextPage()}>{history.isFetchingNextPage ? 'Reading…' : 'Show older'}</button>
      )}
    </div>
  )
}

function KeptOnRoot() {
  const place = useAccountPagePlace(true)
  const unread = unreadOf({ 'page of your account': place })
  return (
    <div className={dangerPanel} data-testid="security">
      <h4 className="text-lg font-bold text-white mb-1">Security</h4>
      <p className="text-xs text-slate-400 mb-3">
        Your password, two-factor sign-in and the history of your account&apos;s sign-ins and changes are kept by Koala, where you sign in.
      </p>
      {unread && <ReadFailed unread={unread} />}
      {place.data && <a href={safeHref(place.data)} className={`${quietButton} inline-block`}>Password, two-factor and security history…</a>}
    </div>
  )
}

export function Security() {
  return useCan()('manage-own-account') ? <History /> : <KeptOnRoot />
}
