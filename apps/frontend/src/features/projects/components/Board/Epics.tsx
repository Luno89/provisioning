import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { errorMessage } from '../../../../api/client'
import { Button } from '../../../../shared/components/Button'
import { Card } from '../../../../shared/components/Card'
import { addEpic, groveKeys } from '../../api/grove'
import { keyedBy, useWorkSource } from '../../lib/work-source'
import { progressLine, progressOf, type Epic, type Feature } from './board'
import { ProgressBar } from './Summary'

const field = 'rounded-md border border-[var(--bark-600)] bg-[var(--bark-900)] px-2 py-1.5 text-[13px] text-slate-100 focus:border-[var(--leaf)] focus:outline-none'

function NewEpic({ plans }: { plans: Epic[] }) {
  const client = useQueryClient()
  const source = useWorkSource()
  const [title, setTitle] = useState('')
  const [picked, setPicked] = useState<string | undefined>()
  const plan = plans.find((entry) => entry.id === picked) ?? plans[0]
  const add = useMutation({
    mutationFn: (treeId: string) => addEpic(treeId, title.trim()),
    onSuccess: () => {
      setTitle('')
      return client.invalidateQueries({ queryKey: keyedBy(source, groveKeys.branches()) })
    },
  })
  if (!plan) return null
  return (
    <form
      aria-label="New epic"
      className="flex flex-wrap items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        add.mutate(plan.id)
      }}
    >
      <input aria-label="Epic" required placeholder="Name a new epic…" value={title} onChange={(event) => setTitle(event.target.value)} className={`${field} min-w-48 flex-1`} />
      {plans.length > 1 && (
        <select aria-label="Plan" value={plan.id} onChange={(event) => setPicked(event.target.value)} className={field}>
          {plans.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
        </select>
      )}
      <Button submit small disabled={add.isPending}>New epic</Button>
      {add.error && <p role="alert" className="w-full text-[12px] text-red-400">{errorMessage(add.error)}</p>}
    </form>
  )
}

function EpicProgress({ feature, points, onOpen, onRoom }: { feature: Feature; points: boolean; onOpen: () => void; onRoom: () => void }) {
  const progress = progressOf([feature])
  return (
    <section aria-label={feature.title}>
      <Card>
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-0 flex-1 space-y-2">
            <button type="button" onClick={onOpen} className="cursor-pointer break-words text-left text-[13px] font-semibold text-slate-200 hover:underline">{feature.title}</button>
            <ProgressBar progress={progress} />
            <p className="text-[12px] text-slate-400">{progressLine(progress)}{points && ` · ${progress.pointsDone} of ${progress.points} points`}</p>
          </div>
          <Button small onClick={onRoom}>Open its room</Button>
        </div>
      </Card>
    </section>
  )
}

export function Epics({ epics, points, onOpenFeature, onRoom }: { epics: Epic[]; points: boolean; onOpenFeature: (branchId: string) => void; onRoom: (branchId: string) => void }) {
  const source = useWorkSource()
  const features = epics.flatMap((epic) => epic.features)
  return (
    <>
      {features.length === 0 && <p className="text-[13px] text-slate-400">No epics yet.</p>}
      {features.map((feature) => <EpicProgress key={feature.id} feature={feature} points={points} onOpen={() => onOpenFeature(feature.id)} onRoom={() => onRoom(feature.id)} />)}
      {source.can('change-work') && <NewEpic plans={epics} />}
    </>
  )
}
