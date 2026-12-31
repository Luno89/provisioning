import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { GripVertical } from 'lucide-react'
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { errorMessage } from '../../../../api/client'
import { Button } from '../../../../shared/components/Button'
import { Card } from '../../../../shared/components/Card'
import { askKoalaIn } from '../../../engine'
import { addStory, groveKeys } from '../../api/grove'
import { getProjectRooms } from '../../api/project-channel'
import { keyedBy, useWorkSource } from '../../lib/work-source'
import { backlogOf, storyOrderAfterMove, unestimated, type Epic, type Feature, type Lined, type Story } from './board'
import { StoryPoints } from './Points'

const field = 'rounded-md border border-[var(--bark-600)] bg-[var(--bark-900)] px-2 py-1.5 text-[13px] text-slate-100 focus:border-[var(--leaf)] focus:outline-none'

const stateSaid = (story: Story): string => {
  switch (story.state) {
    case 'running': return 'Being worked'
    case 'claimed': return 'For review'
    case 'verified': return 'Done'
    case 'failed': return 'Failed'
    case 'todo': return 'Not started'
    case 'blocked': return story.waitsOn.length > 0 ? `Waits on ${story.waitsOn.map((title) => `“${title}”`).join(', ')}` : 'Waits on its workspace'
  }
}

interface RowProps { story: Story; feature: Feature; points: boolean; onOpen: (leafId: string) => void }

function RowBody({ story, feature, points, onOpen }: RowProps) {
  return (
    <>
      <div className="min-w-0 flex-1">
        <button type="button" onClick={() => onOpen(story.leaf.id)} className="cursor-pointer break-words text-left text-[13px] text-slate-200 hover:underline">{story.leaf.title}</button>
        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
          <span className="rounded bg-[var(--bark-700)] px-1.5 text-slate-300">{feature.title}</span>
          <span>{stateSaid(story)}</span>
        </div>
      </div>
      {points && <StoryPoints leaf={story.leaf} />}
    </>
  )
}

const row = 'flex items-center gap-2 border-t border-[var(--bark-700)] py-2 first:border-t-0'

function MovableRow(props: RowProps) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: props.story.leaf.id })
  return (
    <div ref={setNodeRef} data-testid="backlog-story" style={{ transform: CSS.Transform.toString(transform), transition }} className={`${row} ${isDragging ? 'relative z-10 opacity-80' : ''}`}>
      <button type="button" ref={setActivatorNodeRef} {...attributes} {...listeners} aria-label={`Move “${props.story.leaf.title}”`} title="Drag to change the order it is worked in" className="shrink-0 cursor-grab touch-none text-slate-600 hover:text-slate-300 active:cursor-grabbing">
        <GripVertical size={14} aria-hidden="true" />
      </button>
      <RowBody {...props} />
    </div>
  )
}

function Lines({ lines, points, onOpen, onOrder }: { lines: Lined[]; points: boolean; onOpen: (leafId: string) => void; onOrder?: ((branchId: string, order: string[]) => void) | undefined }) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )
  const dropped = (feature: Feature) => (event: DragEndEvent) => {
    const order = event.over && storyOrderAfterMove(feature, String(event.active.id), String(event.over.id))
    if (order) onOrder?.(feature.id, order)
  }
  return lines.map(({ feature, stories }) => (onOrder && stories.length > 1 ? (
    <DndContext key={feature.id} sensors={sensors} collisionDetection={closestCenter} onDragEnd={dropped(feature)}>
      <SortableContext items={stories.map((story) => story.leaf.id)} strategy={verticalListSortingStrategy}>
        {stories.map((story) => <MovableRow key={story.leaf.id} story={story} feature={feature} points={points} onOpen={onOpen} />)}
      </SortableContext>
    </DndContext>
  ) : stories.map((story) => (
    <div key={story.leaf.id} className={row} data-testid="backlog-story"><RowBody story={story} feature={feature} points={points} onOpen={onOpen} /></div>
  ))))
}

function AddStory({ features }: { features: Feature[] }) {
  const client = useQueryClient()
  const source = useWorkSource()
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [picked, setPicked] = useState<string | undefined>()
  const epic = features.find((feature) => feature.id === picked) ?? features[0]
  const add = useMutation({
    mutationFn: (branchId: string) => addStory(branchId, { title: title.trim(), ...(body.trim() ? { body: body.trim() } : {}) }),
    onSuccess: () => {
      setTitle('')
      setBody('')
      return client.invalidateQueries({ queryKey: keyedBy(source, groveKeys.leaves()) })
    },
  })
  if (!epic) return <p className="pt-2 text-[12px] text-slate-400">A story belongs to an epic. Make the first one under Epics.</p>
  return (
    <form
      aria-label="Add a story"
      className="flex flex-wrap items-center gap-2 border-t border-[var(--bark-700)] pt-3"
      onSubmit={(event) => {
        event.preventDefault()
        add.mutate(epic.id)
      }}
    >
      <input aria-label="Story" required placeholder="Add a story…" value={title} onChange={(event) => setTitle(event.target.value)} className={`${field} min-w-48 flex-1`} />
      <input aria-label="What it is for" placeholder="What it is for (optional)" value={body} onChange={(event) => setBody(event.target.value)} className={`${field} min-w-48 flex-1`} />
      <select aria-label="Epic" value={epic.id} onChange={(event) => setPicked(event.target.value)} className={field}>
        {features.map((feature) => <option key={feature.id} value={feature.id}>{feature.title}</option>)}
      </select>
      <Button submit small disabled={add.isPending}>Add</Button>
      {add.error && <p role="alert" className="w-full text-[12px] text-red-400">{errorMessage(add.error)}</p>}
    </form>
  )
}

function AskToEstimate({ projectId, titles, onAsked }: { projectId: string; titles: string[]; onAsked: () => void }) {
  const ask = useMutation({
    mutationFn: async () => {
      const rooms = await getProjectRooms(projectId)
      await askKoalaIn(rooms.general.id, `Estimate how many points these stories are worth, beside the ones that already have points, and put the numbers on a card to approve: ${titles.map((title) => `“${title}”`).join(', ')}.`)
    },
    onSuccess: onAsked,
  })
  return (
    <span className="flex flex-col items-end gap-1">
      <Button small disabled={ask.isPending} onClick={() => ask.mutate()}>Ask Koala to estimate what has no points</Button>
      {ask.error && <span role="alert" className="text-[12px] text-red-400">{errorMessage(ask.error)}</span>}
    </span>
  )
}

export function Backlog({ epics, points, asksIn, onOpenLeaf, onOrder, onAsked }: {
  epics: Epic[]
  points: boolean
  asksIn: string | undefined
  onOpenLeaf: (leafId: string) => void
  onOrder?: ((branchId: string, order: string[]) => void) | undefined
  onAsked: () => void
}) {
  const source = useWorkSource()
  const works = source.can('change-work')
  const { now, next } = backlogOf(epics)
  const titles = unestimated(epics)
  return (
    <>
      <Card title="Now and done">
        {now.length === 0 && <p className="text-[12px] text-slate-400">Nothing is under way or done yet.</p>}
        <Lines lines={now} points={points} onOpen={onOpenLeaf} />
      </Card>
      <Card
        title="Backlog, in the order it will be worked"
        {...(points && works && asksIn && titles.length > 0 ? { action: <AskToEstimate projectId={asksIn} titles={titles} onAsked={onAsked} /> } : {})}
      >
        {next.length === 0 && <p className="pb-2 text-[12px] text-slate-400">Nothing waits to be worked.</p>}
        <Lines lines={next} points={points} onOpen={onOpenLeaf} onOrder={onOrder} />
        {works && <AddStory features={epics.flatMap((epic) => epic.features)} />}
      </Card>
    </>
  )
}
