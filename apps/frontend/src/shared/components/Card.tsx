import { useId, type ReactNode } from 'react'

export function Card({ title, needs = false, action, children }: { title?: string; needs?: boolean; action?: ReactNode; children: ReactNode }) {
  const heading = useId()
  const look = `rounded-[10px] border p-4 ${needs ? 'border-amber-900 bg-[#221c10]' : 'border-[var(--bark-600)] bg-[var(--bark-800)]'}`
  if (title === undefined) return <div className={look}>{children}</div>
  return (
    <section aria-labelledby={heading} className={look}>
      <div className="mb-2.5 flex items-baseline justify-between gap-3">
        <h2 id={heading} className="text-xs font-semibold uppercase tracking-wider text-slate-400">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  )
}
