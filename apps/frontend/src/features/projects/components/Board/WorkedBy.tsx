import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { groveKeys } from '../../api/grove'
import { storyReadKeys } from '../../api/story-reads'
import { keyedBy, useWorkSource } from '../../lib/work-source'
import { unreadOf } from '../../../../shared/lib/unread'
import ReadFailed from '../../../../shared/components/ReadFailed'
import Reading from '../Reading'
import { Feed } from './StoryFeed'

function Steps({ treeId }: { treeId: string }) {
  const source = useWorkSource()
  const run = useQuery({ queryKey: keyedBy(source, groveKeys.run(treeId)), queryFn: () => source.getTreeRun(treeId), refetchInterval: source.pushed ? 10_000 : 3_000 })
  const unread = unreadOf({ 'latest run': run })
  if (unread) return <ReadFailed unread={unread} />
  if (!run.data) return <Reading label="Finding its latest run…" />
  const turnId = 'turnId' in run.data ? run.data.turnId : undefined
  if (!turnId) return <p className="text-[12px] text-slate-500">It has not been worked yet. The steps show here once it is.</p>
  return <Feed key={turnId} turnId={turnId} rootRunId={turnId} live={run.data.state === 'running'} alone />
}

export function WorkedBy({ treeId, named }: { treeId: string; named?: string | undefined }) {
  const source = useWorkSource()
  const [open, setOpen] = useState(false)
  const read = useQuery({ queryKey: keyedBy(source, storyReadKeys.workedBy(treeId)), queryFn: () => source.getWorkedBy(treeId) })
  const unread = unreadOf({ 'way of working': read })
  if (unread) return <ReadFailed unread={unread} />
  if (!read.data) return null
  const { kind, agent, procedure } = read.data
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-1 text-[12px] text-slate-400">
        <p data-testid="worked-by">
          {named ? `${named} is worked by ` : 'Worked by '}
          <span className="text-slate-200">{agent.name ?? agent.slug}</span>
          {!agent.name && ', an agent that is not here any more'}
          {procedure && <>{' with '}{source.can('see-owners-records')
            ? <a href={`#/agents/procedures/${encodeURIComponent(procedure.id)}`} className="text-sky-300 hover:underline">{procedure.name}</a>
            : <span className="text-slate-200">{procedure.name}</span>}</>}
          {kind && `, the way ${kind} is worked`}
        </p>
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="cursor-pointer text-sky-300 hover:underline">{open ? 'Hide its steps' : 'See its steps'}</button>
      </div>
      {open && <Steps treeId={treeId} />}
    </div>
  )
}
