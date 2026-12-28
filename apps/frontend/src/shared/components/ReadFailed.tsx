import { AlertTriangle } from 'lucide-react'
import { errorMessage } from '../../api/client'
import type { Unread } from '../lib/unread'

const shownSince = (at: Date): string => at.toLocaleString(undefined, {
  ...(at.toDateString() === new Date().toDateString() ? {} : { month: 'short', day: 'numeric' }), hour: '2-digit', minute: '2-digit',
})

const saidOf = ({ what, error, since }: Unread): string => (since
  ? `Koala has not been able to refresh its ${what} since ${shownSince(since)}, so what is shown may be out of date: ${errorMessage(error)}`
  : `Koala could not read its ${what}: ${errorMessage(error)}`)

export function ReadFailed({ unread, said, className = '' }: { unread: Unread; said?: string | undefined; className?: string }) {
  return (
    <div role="alert" className={`flex flex-wrap items-center gap-2 text-[12px] text-amber-200 ${className}`}>
      <AlertTriangle size={13} className="shrink-0 text-amber-400" aria-hidden="true" />
      <span>{said ?? saidOf(unread)}</span>
      <button type="button" onClick={unread.retry} className="rounded border border-slate-600 px-3 py-1 text-xs text-slate-200 hover:bg-slate-800 cursor-pointer">Try again</button>
    </div>
  )
}

export default ReadFailed
