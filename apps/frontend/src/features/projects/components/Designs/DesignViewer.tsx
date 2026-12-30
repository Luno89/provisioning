import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { Button } from '../../../../shared/components/Button'
import ReadFailed from '../../../../shared/components/ReadFailed'
import { shownTime } from '../../../../shared/lib/shown-time'
import type { ProjectDesign } from '../../api/designs'
import { useDesignChange, useDesignDecision, useDesignPages, type Deciding } from '../../hooks/useDesigns'
import { byWhom, choiceAt, optionOf } from '../../lib/designs'
import Reading from '../Reading'
import { LockedFrame } from './LockedFrame'

const PageEditor = lazy(() => import('./PageEditor'))

const WIDTHS =[{ name: 'Desktop', width: '100%' }, { name: 'Phone', width: '390px' }] as const

interface Opened {
  projectId: string
  design: ProjectDesign
  optionId: string
  onClose: () => void
}

export function OpenedDesign({ approves, edits, ...opened }: Opened & { approves: boolean; edits: boolean }) {
  const decision = useDesignDecision(opened.projectId, opened.design.id)
  const stands = opened.design.stands !== 'set-aside'
  return <DesignViewer {...opened} deciding={approves && stands ? decision : undefined} edits={edits && stands} />
}

function DesignViewer({ projectId, design, optionId, deciding, edits, onClose }: Opened & { deciding: Deciding | undefined; edits: boolean }) {
  const option = optionOf(design, optionId)
  const [choice, setChoice] = useState(() => (design.approval?.optionId === optionId ? { optionId, version: design.approval.version } : choiceAt(design, optionId)))
  const [at, setAt] = useState(0)
  const [width, setWidth] = useState<typeof WIDTHS[number]>(WIDTHS[0])
  const [edited, setEdited] = useState<ReadonlyMap<number, string>>()
  const { pages, reading, unread } = useDesignPages(projectId, design.id, choice)
  const changing = useDesignChange(projectId, design.id, onClose)
  const opened = useRef<HTMLDivElement>(null)
  useEffect(() => { opened.current?.focus() }, [])
  const unsaved = edited !== undefined && edited.size > 0
  useEffect(() => {
    if (!unsaved) return undefined
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [unsaved])

  const version = option.versions.find((held) => held.number === choice.version)!
  const { approval } = design
  const approved = approval?.optionId === choice.optionId && approval.version === choice.version
  const page = pages?.[at]
  const keep = (html: string) => setEdited((was) => {
    const next = new Map(was)
    if (html === page!.html) next.delete(at)
    else next.set(at, html)
    return next
  })
  const problem = edited ? changing.problem : deciding?.problem
  return (
    <div
      ref={opened}
      role="dialog"
      aria-modal="true"
      aria-label={design.title}
      tabIndex={-1}
      onKeyDown={(event) => { if (event.key === 'Escape' && !edited) onClose() }}
      className="fixed inset-0 z-50 flex flex-col gap-3 bg-[var(--bark-950)] p-4 text-slate-200 outline-none"
    >
      <header className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1">
          <h2 className="break-words text-sm font-semibold text-slate-100">{design.title} · {option.name}</h2>
          <p className="text-xs text-slate-400">
            made by {version.by} · {shownTime(version.at)}{approved && ` · approved by ${byWhom(approval.by)}`}
          </p>
          {unsaved && <p role="status" className="text-xs text-amber-300">Your changes are not saved yet.</p>}
        </div>
        {!edited && option.versions.length > 1 && (
          <select
            aria-label="Version"
            value={choice.version}
            onChange={(event) => { setChoice({ optionId, version: Number(event.target.value) }); setAt(0) }}
            className="rounded-md border border-[var(--bark-600)] bg-[var(--bark-800)] px-2 py-1 text-xs"
          >
            {option.versions.map(({ number }) => <option key={number} value={number}>Version {number}</option>)}
          </select>
        )}
        <div role="group" aria-label="Width" className="flex gap-1">
          {WIDTHS.map((one) => (
            <button
              key={one.name}
              type="button"
              aria-pressed={one.name === width.name}
              onClick={() => setWidth(one)}
              className={`cursor-pointer rounded-md border px-2 py-1 text-xs ${one.name === width.name ? 'border-emerald-500/60 bg-[var(--bark-700)] text-white' : 'border-[var(--bark-600)] text-slate-300 hover:bg-[var(--bark-800)]'}`}
            >
              {one.name}
            </button>
          ))}
        </div>
        {edited ? (
          <>
            <Button small disabled={changing.busy} onClick={() => setEdited(undefined)}>Discard</Button>
            <Button small look="primary" disabled={!unsaved || changing.busy} onClick={() => changing.save(choice, Array.from(edited, ([index, html]) => ({ page: index + 1, html })))}>Save as a new version</Button>
          </>
        ) : (
          <>
            {edits && pages && <Button small onClick={() => setEdited(new Map())}>Edit</Button>}
            {deciding && !approved && <Button small look="primary" disabled={deciding.busy} onClick={() => deciding.approve(choice)}>Approve this version</Button>}
            <Button small onClick={onClose}>Close</Button>
          </>
        )}
      </header>
      {problem && <p role="alert" className="shrink-0 text-xs text-rose-300">{problem}</p>}
      {unread && <ReadFailed unread={unread} />}
      {reading && <Reading label="Opening its pages…" />}
      {pages && page && (
        <>
          <nav aria-label="Pages" className="flex shrink-0 items-center gap-3 text-xs">
            <Button small disabled={at === 0} onClick={() => setAt(at - 1)}>Previous page</Button>
            <span aria-live="polite">page {at + 1} of {pages.length}: {page.name}</span>
            <Button small disabled={at === pages.length - 1} onClick={() => setAt(at + 1)}>Next page</Button>
          </nav>
          {edited ? (
            <Suspense fallback={<Reading label="Opening the editor…" />}>
              <PageEditor key={at} html={edited.get(at) ?? page.html} width={width.width} onChange={keep} />
            </Suspense>
          ) : (
            <div className="flex min-h-0 flex-1 justify-center overflow-auto rounded-lg border border-[var(--bark-700)] bg-[var(--bark-900)]">
              <LockedFrame page={page} width={width.width} />
            </div>
          )}
        </>
      )}
      <p className="shrink-0 text-xs text-slate-400">
        {edited
          ? 'Saving keeps every earlier version too, and tells the room which pages you changed. A script in a page is not kept.'
          : 'Sample content in a locked frame: this page cannot sign in, send anything or reach your Koala.'}
      </p>
    </div>
  )
}
