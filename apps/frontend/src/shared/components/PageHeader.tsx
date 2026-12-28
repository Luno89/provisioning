import type { ReactNode } from 'react'

export interface WayBack { label: string; onBack: () => void }

export function PageHeader({ title, about, back, action }: { title: string; about?: string; back?: WayBack; action?: ReactNode }) {
  return (
    <header className="mb-5 flex items-start gap-4 max-[760px]:flex-wrap">
      <div className="min-w-0 flex-1">
        {back && (
          <button type="button" onClick={back.onBack} aria-label={`Back to ${back.label}`} className="mb-1.5 cursor-pointer text-xs text-slate-400 underline underline-offset-2 hover:text-slate-200">
            ‹ {back.label}
          </button>
        )}
        <h1 className="text-[22px] font-semibold leading-tight text-slate-100 max-[760px]:text-xl">{title}</h1>
        {about && <p className="mt-1 max-w-[62ch] text-sm text-slate-400">{about}</p>}
      </div>
      {action && <div className="flex flex-none gap-2 max-[760px]:w-full max-[760px]:*:flex-1">{action}</div>}
    </header>
  )
}
