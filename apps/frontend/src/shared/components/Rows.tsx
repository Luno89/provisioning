import type { ReactNode } from 'react'

export function Rows({ label, children }: { label: string; children: ReactNode }) {
  return <ul aria-label={label} className="flex flex-col">{children}</ul>
}

export function Row({ title, detail, lead, children }: { title: string; detail?: ReactNode; lead?: ReactNode; children?: ReactNode }) {
  return (
    <li className="flex items-center gap-3 border-t border-[var(--bark-700)] px-0.5 py-[11px] first:border-t-0 max-[760px]:flex-wrap">
      {lead}
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-semibold text-slate-100">{title}</div>
        {detail && <div className="text-[12.5px] text-slate-400">{detail}</div>}
      </div>
      {children && <div className="flex flex-none gap-2">{children}</div>}
    </li>
  )
}
