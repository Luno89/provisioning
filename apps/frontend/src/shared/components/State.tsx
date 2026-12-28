import type { ReactNode } from 'react'

export type StateTone = 'good' | 'warn' | 'bad' | 'off'

const LOOK: Record<StateTone, { dot: string; text: string }> = {
  good: { dot: 'bg-emerald-400', text: 'text-emerald-300' },
  warn: { dot: 'bg-amber-400', text: 'text-amber-300' },
  bad: { dot: 'bg-rose-500', text: 'text-rose-300' },
  off: { dot: 'bg-slate-500', text: 'text-slate-400' },
}

export function State({ tone, children, testId }: { tone: StateTone; children: ReactNode; testId?: string }) {
  const look = LOOK[tone]
  return (
    <span data-testid={testId} className={`inline-flex shrink-0 items-center gap-1.5 text-xs font-semibold ${look.text}`}>
      <span className={`h-2 w-2 rounded-full ${look.dot}`} aria-hidden="true" />
      {children}
    </span>
  )
}
