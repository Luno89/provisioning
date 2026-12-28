import { useId, type ReactNode } from 'react'

export function Card({ title, needs = false, children }: { title?: string; needs?: boolean; children: ReactNode }) {
  const heading = useId()
  const look = `rounded-[10px] border p-4 ${needs ? 'border-amber-900 bg-[#221c10]' : 'border-[var(--bark-600)] bg-[var(--bark-800)]'}`
  if (title === undefined) return <div className={look}>{children}</div>
  return (
    <section aria-labelledby={heading} className={look}>
      <h2 id={heading} className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-slate-400">{title}</h2>
      {children}
    </section>
  )
}
