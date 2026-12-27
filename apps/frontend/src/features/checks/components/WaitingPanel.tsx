import type { ReactNode } from 'react'
import { unreadOf, type Read } from '../../../shared/lib/unread'
import ReadFailed from '../../../shared/components/ReadFailed'
import { panelClass } from '../shared'

export default function WaitingPanel({ title, what, query, count, children }: { title: string; what: string; query: Read; count: number; children: ReactNode }) {
  const unread = unreadOf({ [what]: query })
  const failed = unread && <ReadFailed unread={unread} />
  if (count === 0) return failed ? <section className={panelClass}>{failed}</section> : null

  return (
    <section className={`flex flex-col gap-3 ${panelClass}`}>
      <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">{title} ({count})</h3>
      {failed}
      {children}
    </section>
  )
}
