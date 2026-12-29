import { useState } from 'react'
import { Button, ButtonLink } from '../../../../shared/components/Button'
import ReadFailed from '../../../../shared/components/ReadFailed'
import { shownTime } from '../../../../shared/lib/shown-time'
import type { DesignOption, ProjectDesign } from '../../api/designs'
import { useDesignDecision, useProjectDesigns } from '../../hooks/useDesigns'
import { byWhom, newestOf, standsSaid } from '../../lib/designs'
import { projectHash } from '../../lib/project-place'
import { DesignViewer } from './DesignViewer'

const BUILT: Readonly<Record<string, string>> = { running: ', being built', claimed: ', being built', succeeded: ', built' }

function standsOf(design: ProjectDesign, option: DesignOption): string {
  const { approval, story, stands } = design
  if (approval) return approval.optionId === option.id ? `approved by ${byWhom(approval.by)}${BUILT[story?.status ?? ''] ?? ''}` : 'not chosen'
  return stands === 'waiting' ? `waiting for a yes in ${design.roomTitle}` : standsSaid(design)
}

function Mockup({ projectId, design, option, approves }: { projectId: string; design: ProjectDesign; option: DesignOption; approves: boolean }) {
  const decision = useDesignDecision(projectId, design.id)
  const [open, setOpen] = useState(false)
  const name = `${design.title}, ${option.name}`
  const { pages, at } = newestOf(option)
  return (
    <li className="space-y-1 rounded-md border border-[var(--bark-700)] px-2 py-1.5">
      <p className="break-words text-slate-200">{name}</p>
      <p className="text-[11px] text-slate-400">{pages.length} {pages.length === 1 ? 'page' : 'pages'} · {shownTime(at)} · {standsOf(design, option)}</p>
      <div className="flex gap-2">
        <Button small label={`Open ${name}`} onClick={() => setOpen(true)}>Open</Button>
        {design.room && <ButtonLink small href={projectHash({ id: projectId, tab: 'talk', room: design.room })} label={`Open the room of ${name}`}>Open its room</ButtonLink>}
      </div>
      {open && <DesignViewer projectId={projectId} design={design} optionId={option.id} deciding={approves && design.stands !== 'set-aside' ? decision : undefined} onClose={() => setOpen(false)} />}
    </li>
  )
}

export function MockupsMade({ projectId, approves }: { projectId: string; approves: boolean }) {
  const { designs, unread } = useProjectDesigns(projectId)
  return (
    <>
      {unread && <ReadFailed unread={unread} />}
      {designs.length > 0 && (
        <section className="space-y-2 border-t border-[var(--bark-700)] pt-2 text-[12px]">
          <h3 className="px-1 text-[11px] font-bold uppercase tracking-wider text-slate-400">Mockups Koala made</h3>
          <ul aria-label="Mockups Koala made" className="space-y-2">
            {designs.flatMap((design) => design.options.map((option) => <Mockup key={`${design.id} ${option.id}`} projectId={projectId} design={design} option={option} approves={approves} />))}
          </ul>
        </section>
      )}
    </>
  )
}
