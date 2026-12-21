import { AlertTriangle } from 'lucide-react'
import { errorMessage } from '../../api/client'
import type { Unread } from '../lib/unread'

export function ReadFailed({ unread, said, className = '' }: { unread: Unread; said?: string; className?: string }) {
  return (
    <div role="alert" className={`flex flex-wrap items-center gap-2 text-[12px] text-amber-200 ${className}`}>
      <AlertTriangle size={13} className="shrink-0 text-amber-400" aria-hidden="true" />
      <span>{said ?? `Koala could not read its ${unread.what}: ${errorMessage(unread.error)}`}</span>
      <button type="button" onClick={unread.retry} className="rounded border border-slate-600 px-3 py-1 text-xs text-slate-200 hover:bg-slate-800 cursor-pointer">Try again</button>
    </div>
  )
}

export default ReadFailed
