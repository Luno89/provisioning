import { useState } from 'react'
import { Button } from '../../../../shared/components/Button'
import { State } from '../../../../shared/components/State'
import { shownTime } from '../../../../shared/lib/shown-time'
import type { ProjectDesign } from '../../api/designs'
import { useDesignDecision } from '../../hooks/useDesigns'
import { byWhom, choiceAt, newestOf, optionOf, standsSaid } from '../../lib/designs'
import { DesignViewer } from './DesignViewer'

const TONE = { waiting: 'warn', approved: 'good', 'set-aside': 'off' } as const

function ChangeAsked({ design, onAsk, onDone }: { design: ProjectDesign; onAsk: (text: string) => void; onDone: () => void }) {
  const [change, setChange] = useState('')
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        onAsk(`Change the design “${design.title}” (design ${design.id}): ${change.trim()}`)
        onDone()
      }}
    >
      <input
        aria-label="What should change?"
        placeholder="What should change?"
        autoFocus
        value={change}
        onChange={(event) => setChange(event.target.value)}
        className="min-w-48 flex-1 rounded-md border border-[var(--bark-600)] bg-[var(--bark-900)] px-2 py-1 text-[13px]"
      />
      <Button submit small look="primary" disabled={change.trim() === ''}>Ask Koala</Button>
      <Button small onClick={onDone}>Cancel</Button>
    </form>
  )
}

export function DesignCard({ projectId, design, approves, onAsk }: {
  projectId: string
  design: ProjectDesign
  approves: boolean
  onAsk?: ((text: string) => void) | undefined
}) {
  const decision = useDesignDecision(projectId, design.id)
  const only = design.options.length === 1 ? design.options[0]!.id : undefined
  const [picked, setPicked] = useState(only)
  const [open, setOpen] = useState<string | undefined>(undefined)
  const [asking, setAsking] = useState(false)
  const { approval, story, stands } = design
  const waits = stands === 'waiting'
  const chosen = only ?? picked
  return (
    <section className="my-2 flex w-full flex-col gap-3 rounded-lg border border-[var(--bark-600)] bg-[var(--bark-800)] p-3 text-[13px] text-slate-200" aria-label={`Design ${design.title}`} data-testid="design-card">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 className="min-w-0 break-words font-semibold text-slate-100">{design.title}</h3>
        {story && <span className="text-xs text-slate-400">for “{story.title}”</span>}
        <State tone={TONE[stands]}>{standsSaid(design)}</State>
      </div>

      <ul className="flex flex-wrap gap-2">
        {design.options.map((option) => {
          const newest = newestOf(option)
          const about = option.versions.length > 1 ? `${option.name}, version ${newest.number}` : option.name
          return (
            <li key={option.id} className={`flex min-w-48 flex-1 items-center justify-between gap-3 rounded-md border px-3 py-2 ${approval?.optionId === option.id || (waits && chosen === option.id) ? 'border-emerald-500/60' : 'border-[var(--bark-600)]'}`}>
              {waits && approves && !only
                ? <label className="flex min-w-0 cursor-pointer items-center gap-2"><input type="radio" name={`design-${design.id}`} checked={picked === option.id} onChange={() => setPicked(option.id)} /><span className="break-words">{about}</span></label>
                : <span className="min-w-0 break-words">{about}</span>}
              <Button small label={`Open ${option.name}`} onClick={() => setOpen(option.id)}>Open</Button>
            </li>
          )
        })}
      </ul>

      {approval && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div data-testid="design-approved">
            <p>{optionOf(design, approval.optionId).name}{optionOf(design, approval.optionId).versions.length > 1 && `, version ${approval.version}`}, approved by {byWhom(approval.by)} · {shownTime(approval.at)}{story && ' · this is the story’s design now'}</p>
            {story && <p className="text-xs text-slate-400">The finished page is checked against it.</p>}
          </div>
          {approval.canTakeBack && approves && <Button small disabled={decision.busy} onClick={decision.takeBack}>Take the approval back</Button>}
        </div>
      )}

      {waits && !approves && <p className="text-xs text-slate-400">Your role on this project can comment on designs, not approve them.</p>}
      {decision.problem && open === undefined && <p role="alert" className="text-xs text-rose-300">{decision.problem}</p>}
      {asking && onAsk
        ? <ChangeAsked design={design} onAsk={onAsk} onDone={() => setAsking(false)} />
        : stands !== 'set-aside' && (
          <div className="flex flex-wrap gap-2">
            {waits && approves && <Button small look="primary" disabled={!chosen || decision.busy} onClick={() => decision.approve(choiceAt(design, chosen!))}>Approve this design</Button>}
            {onAsk && <Button small onClick={() => setAsking(true)}>Ask for a change</Button>}
          </div>
        )}
      {open !== undefined && <DesignViewer projectId={projectId} design={design} optionId={open} deciding={approves && stands !== 'set-aside' ? decision : undefined} onClose={() => setOpen(undefined)} />}
    </section>
  )
}
