import { useMutation, useQueryClient } from '@tanstack/react-query'
import { errorMessage } from '../../../../api/client'
import { Button } from '../../../../shared/components/Button'
import { groveKeys, setStoryPoints } from '../../api/grove'
import { projectKeys, turnPoints } from '../../api/projects'
import { pointsSaid } from '../../lib/item-change'
import type { Leaf } from '../../lib/leaf-types'
import { keyedBy, useWorkSource } from '../../lib/work-source'
import { canOn } from '../../../platform'
import type { LinkedProject } from '../Workspace/BuildsDeploysPanel'

const entered = (text: string): number | string | null => {
  if (text === '') return null
  return /^\d+$/.test(text) ? Number(text) : text
}

export function StoryPoints({ leaf }: { leaf: Pick<Leaf, 'id' | 'title' | 'points'> }) {
  const client = useQueryClient()
  const source = useWorkSource()
  const save = useMutation({
    mutationFn: (points: number | string | null) => setStoryPoints(leaf.id, points),
    onSuccess: () => client.invalidateQueries({ queryKey: keyedBy(source, groveKeys.leaves()) }),
  })
  if (!source.can('change-work')) {
    return leaf.points === undefined ? null : <span className="whitespace-nowrap rounded-full border border-[var(--bark-600)] px-2 text-[11px] text-slate-300">{pointsSaid(leaf.points)}</span>
  }
  const was = leaf.points === undefined ? '' : String(leaf.points)
  return (
    <span className="flex shrink-0 flex-col items-end gap-0.5">
      <span className="flex items-center gap-1 text-[11px] text-slate-400">
        <input
          key={was}
          defaultValue={was}
          placeholder="?"
          inputMode="numeric"
          aria-label={`Points of “${leaf.title}”`}
          onBlur={(event) => {
            const text = event.target.value.trim()
            if (text !== was) save.mutate(entered(text))
          }}
          onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }}
          className="w-11 rounded-md border border-[var(--bark-600)] bg-[var(--bark-900)] px-1.5 py-0.5 text-center text-slate-100 focus:border-[var(--leaf)] focus:outline-none"
        />
        points
      </span>
      {save.error && <span role="alert" className="text-[11px] text-red-400">{errorMessage(save.error)}</span>}
    </span>
  )
}

export type CountedProject = Pick<LinkedProject, 'id' | 'usesPoints' | 'can'>

export function PointsSwitch({ project }: { project: CountedProject }) {
  const client = useQueryClient()
  const source = useWorkSource()
  const turn = useMutation({
    mutationFn: (on: boolean) => turnPoints(project.id, on),
    onSuccess: () => client.invalidateQueries({ queryKey: keyedBy(source, projectKeys.list()) }),
  })
  if (!canOn(project, 'work')) return null
  const on = project.usesPoints === true
  return (
    <>
      <Button small disabled={turn.isPending} onClick={() => turn.mutate(!on)}>{on ? 'Turn points off' : 'Turn points on'}</Button>
      {turn.error && <span role="alert" className="text-[11px] text-red-400">{errorMessage(turn.error)}</span>}
    </>
  )
}
