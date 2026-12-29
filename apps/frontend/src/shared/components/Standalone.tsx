import type { ReactNode } from 'react'
import { Koala } from './Koala'
import { PageHeader } from './PageHeader'

export type StandaloneWidth = 'narrow' | 'medium' | 'wide'

const WIDTH: Record<StandaloneWidth, string> = { narrow: 'max-w-[440px]', medium: 'max-w-[620px]', wide: 'max-w-4xl' }

export function Standalone({ title, about, width = 'narrow', action, foot, testId, children }: {
  title: string
  about?: string | undefined
  width?: StandaloneWidth
  action?: ReactNode
  foot?: ReactNode
  testId?: string
  children: ReactNode
}) {
  return (
    <div data-testid={testId} className="flex min-h-screen justify-center bg-[var(--bark-900)] px-6 py-10 text-slate-100 max-[760px]:px-4 max-[760px]:py-6">
      <div className={`w-full ${WIDTH[width]}`}>
        <p className="mb-6 flex items-center gap-2.5 text-lg font-bold tracking-tight text-slate-100">
          <Koala size={34} mood="idle" />
          <span>Koala</span>
        </p>
        <PageHeader title={title} {...(about === undefined ? {} : { about })} action={action} />
        <div className="space-y-4">{children}</div>
        {foot && <footer className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-400">{foot}</footer>}
      </div>
    </div>
  )
}
