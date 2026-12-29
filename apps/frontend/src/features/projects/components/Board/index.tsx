import { useEffect, useMemo, useRef, useState } from 'react'
import { useQueries, useQuery } from '@tanstack/react-query'
import { MessageSquarePlus } from 'lucide-react'
import LeafDetail from '../LeafDetail'
import { engineKeys, turnOfRun } from '../../../engine'
import { releaseKeys } from '../../../releases'
import type { PipelineRun } from '../PipelineRunRow'
import { canOn } from '../../../platform'
import { Button } from '../../../../shared/components/Button'
import TreeAsks from '../Workspace/TreeAsks'
import { groveKeys, listTreeTypes } from '../../api/grove'
import type { LeafStatus } from '../../lib/leaf-types'
import { GENERAL, epicRoom, storyRoom } from '../../lib/project-place'
import { asksOf } from '../../lib/tree-run'
import { useProjectDesigns } from '../../hooks/useDesigns'
import { storyMarks } from '../../lib/designs'
import { useProjectWork } from '../../hooks/useProjectWork'
import { ProjectStoredFiles } from '../../../files'
import { keyedBy, useWorkSource } from '../../lib/work-source'
import { RepositoryFiles } from '../../../files'
import { StoryDrops } from './StoryDrops'
import { storyFolder } from '../../../files'
import Reading from '../Reading'
import ReadFailed from '../../../../shared/components/ReadFailed'
import { firstUnread, nothingRead, unreadOf, unreadOfEach } from '../../../../shared/lib/unread'
import { buildBoard, byRank, featureOnly, progressOf, storyRunIds, type Epic } from './board'
import { Backlog } from './Backlog'
import { Epics } from './Epics'
import { StoryPoints } from './Points'
import { BoardSummary, type BoardView } from './Summary'
import { StoryTasks } from './StoryTasks'
import { StoryFeed } from './StoryFeed'
import { WorkedBy } from './WorkedBy'
import { useBoardOrder } from './useBoardOrder'
import { Swimlanes } from './Swimlanes'
import { Breadcrumbs, type Crumb } from './Breadcrumbs'
import { FeatureDelete } from './FeatureDelete'

const STARTABLE: ReadonlySet<LeafStatus> = new Set(['pending', 'running', 'claimed'])

const taskCount = (tasks: readonly { status: string }[]) => {
  const counted = tasks.filter((task) => task.status !== 'dropped' && task.status !== 'proposed')
  return { done: counted.filter((task) => task.status === 'done').length, total: counted.length }
}

type Main = { kind: 'board'; epicId?: string | undefined } | { kind: 'story'; id: string } | { kind: 'feature'; id: string }

const mainFrom = (branchId: string | undefined, leafId: string | undefined): Main =>
  leafId ? { kind: 'story', id: leafId } : branchId ? { kind: 'feature', id: branchId } : { kind: 'board' }

export function ProjectBoard({ treeId, projectId, branchId, leafId, onOpen, onRoom }: {
  treeId?: string | undefined
  projectId?: string | undefined
  branchId?: string | undefined
  leafId?: string | undefined
  onOpen: (place: { branchId?: string | undefined; leafId?: string | undefined }) => void
  onRoom: (room: string) => void
}) {
  const source = useWorkSource()
  const { branches, leaves, tree, project, projectTrees, reading, unread } = useProjectWork({ treeId, projectId })
  const settled = !reading && !nothingRead(unread)
  const every = source.pushed ? 10_000 : 3_000

  const [epicId, setEpicId] = useState<string | undefined>(undefined)
  const addressed = mainFrom(branchId, leafId)
  const main: Main = addressed.kind === 'board' ? { kind: 'board', epicId } : addressed
  const go = (next: Main) => {
    setEpicId(next.kind === 'board' ? next.epicId : undefined)
    if (next.kind === 'board') onOpen({})
    else if (next.kind === 'feature') onOpen({ branchId: next.id })
    else onOpen({ branchId: leaves.find((leaf) => leaf.id === next.id)?.branchId ?? branchId, leafId: next.id })
  }

  const itemOpen = main.kind !== 'board'

  const tasks = useQuery({ queryKey: keyedBy(source, engineKeys.tasks()), queryFn: source.listTasks, enabled: source.can('see-owners-records'), refetchInterval: every })
  const releases = useQuery({ queryKey: keyedBy(source, releaseKeys.list(project?.id ?? '')), queryFn: () => source.listReleases(project!.id), enabled: canOn(project, 'see-builds'), refetchInterval: every })
  const runs = useQuery<PipelineRun[]>({ queryKey: keyedBy(source, ['project-runs', project?.id ?? '']), queryFn: () => source.listProjectRuns(project!.id), enabled: Boolean(project), ...(source.pushed ? {} : { refetchInterval: every }) })

  const treeRuns = useQueries({
    queries: projectTrees.map((entry) => ({ queryKey: keyedBy(source, groveKeys.run(entry.id)), queryFn: () => source.getTreeRun(entry.id), enabled: source.can('see-owners-records'), refetchInterval: every })),
    combine: (results) => ({ asking: results.flatMap((run) => asksOf(run.data)), unread: unreadOfEach('trees\' runs', results) }),
  })
  const asking = treeRuns.asking

  const storyTurns = useMemo(() => {
    const turns = new Map<string, string[]>()
    for (const runId of storyRunIds(leaves)) turns.set(turnOfRun(runId), [...(turns.get(turnOfRun(runId)) ?? []), runId])
    return [...turns]
  }, [leaves])
  const storyEndings = useQueries({
    queries: storyTurns.map(([turnId, runIds]) => ({ queryKey: keyedBy(source, engineKeys.endings(runIds)), queryFn: () => source.listRunEndings(turnId, runIds), refetchInterval: every })),
    combine: (results) => ({ endings: results.flatMap((result) => result.data ?? []), unread: unreadOfEach('how stories\' runs ended', results) }),
  })
  const endings = storyEndings.endings

  const treeTypes = useQuery({ queryKey: groveKeys.treeTypes(), queryFn: listTreeTypes, staleTime: Infinity, enabled: source.pushed && source.can('see-owners-records') })
  const shown = useProjectDesigns(project?.id)
  const marksUnread =firstUnread(unreadOf({ tasks, releases, builds: runs, 'tree types': treeTypes }), treeRuns.unread, storyEndings.unread, shown.unread)
  const epics = useMemo(() => buildBoard({
    trees: projectTrees,
    types: treeTypes.data,
    branches,
    leaves,
    tasks: tasks.data,
    releases: releases.data?.releases,
    runs: runs.data,
    asking,
    endings,
    designs: storyMarks(shown.designs),
  }), [projectTrees, treeTypes.data, branches, leaves, tasks.data, releases.data, runs.data, asking, endings, shown.designs])

  const order = useBoardOrder()
  const [view, setView] = useState<BoardView>('Board')
  const points = project?.usesPoints === true
  const openLeaf = main.kind === 'story' ? leaves.find((leaf) => leaf.id === main.id) : undefined
  const featureId = main.kind === 'feature' ? main.id : openLeaf?.branchId
  const openBranch = featureId ? branches.find((branch) => branch.id === featureId) : undefined
  const openEpic: Epic | undefined = openBranch ? epics.find((epic) => epic.id === openBranch.treeId) : undefined
  const openFeature = openEpic?.features.find((feature) => feature.id === featureId)

  const mainRef = useRef<HTMLDivElement>(null)
  const mainKey = main.kind === 'board' ? `board:${main.epicId ?? ''}` : `${main.kind}:${main.id}`
  useEffect(() => {
    const at = mainRef.current
    if (!at) return
    const epicId = mainKey.startsWith('board:') ? mainKey.slice('board:'.length) : ''
    const epic = epicId ? Array.from(at.querySelectorAll<HTMLElement>('[data-epic]')).find((section) => section.dataset.epic === epicId) : undefined
    if (epic) epic.scrollIntoView?.({ block: 'start' })
    else at.scrollTop = 0
  }, [mainKey])

  const title = project?.name ?? tree?.name ?? 'Board'
  const crumbs: Crumb[] = [
    { label: title, onOpen: () => go({ kind: 'board' }) },
    ...(openEpic && (epics.length > 1 || openEpic.name !== title) ? [{ label: openEpic.name, onOpen: () => go({ kind: 'board', epicId: openEpic.id }) }] : []),
    ...(openBranch ? [{ label: openBranch.title, onOpen: () => go({ kind: 'feature', id: openBranch.id }) }] : []),
    ...(openLeaf ? [{ label: openLeaf.title }] : []),
  ]

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-3" data-testid="project-board">
      <div ref={mainRef} className="flex-1 min-w-0 min-h-0 flex flex-col gap-3 overflow-y-auto" data-testid="board-main">
        {main.kind === 'board' && (
          <>
            {unread && <ReadFailed unread={unread} className="px-1 py-2" />}
            {!nothingRead(unread) && marksUnread && <ReadFailed unread={marksUnread} className="px-1 py-2" />}
            {!nothingRead(unread) && reading &&<Reading label="Reading its epics and stories…" className="px-1 py-2" />}

            {settled && epics.length === 0 && project && !source.can('threads') && (
              <p className="rounded-lg border border-dashed border-[var(--bark-600)] p-6 text-center text-[13px] text-slate-400">No work is planned on this project yet.</p>
            )}

            {settled && epics.length === 0 && project && source.can('threads') && (
              <div className="rounded-lg border border-dashed border-[var(--bark-600)] p-6 flex flex-col items-center gap-3 text-center text-slate-400">
                <MessageSquarePlus size={24} className="text-slate-600" aria-hidden="true" />
                <p className="text-[13px] max-w-md">No work planned yet. Plan it with Koala in the project&apos;s talk; once the plan is approved, its epics and stories appear here.</p>
                <button
                  type="button"
                  onClick={() => onRoom(GENERAL)}
                  className="text-[12px] px-3 py-1.5 rounded-lg bg-[var(--leaf-stem)] hover:bg-[var(--leaf)] text-white cursor-pointer"
                >
                  Plan it in the talk
                </button>
              </div>
            )}

            {settled && epics.length > 0 && (
              <BoardSummary progress={progressOf(epics.flatMap((epic) => epic.features))} project={project} view={view} onView={setView} />
            )}
            {settled && projectTrees.map((entry) => <WorkedBy key={entry.id} treeId={entry.id} named={projectTrees.length > 1 ? entry.name : undefined} />)}

            {settled && epics.length > 0 && view === 'Backlog' && (
              <>
                {order.error && <p className="text-[11px] text-red-400" role="alert">{order.error}</p>}
                <Backlog
                  epics={epics}
                  points={points}
                  asksIn={project && canOn(project, 'ask') ? project.id : undefined}
                  onOpenLeaf={(id) => go({ kind: 'story', id })}
                  onOrder={order.can ? order.orderStories : undefined}
                  onAsked={() => onRoom(GENERAL)}
                />
              </>
            )}

            {settled && epics.length > 0 && view === 'Epics' && (
              <Epics epics={epics} points={points} onOpenFeature={(id) => go({ kind: 'feature', id })} onRoom={(id) => onRoom(epicRoom(id))} />
            )}

            {settled && view === 'Board' && epics.map((epic) => (
              <section key={epic.id} data-epic={epic.id} className="rounded-lg border border-[var(--bark-700)] bg-[var(--bark-900)] p-3 space-y-2" aria-label={epic.name} data-testid="epic">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <h2 className="text-[13px] font-semibold text-slate-200 break-words">{epic.name}</h2>
                  {epic.version && <span className="text-[11px] px-1.5 rounded bg-[var(--bark-800)] text-slate-300" data-testid="epic-version">{epic.version}</span>}
                  <span className="text-[11px] text-slate-500">
                    {epic.features.length} {epic.features.length === 1 ? 'epic' : 'epics'}, {epic.total} {epic.total === 1 ? 'story' : 'stories'} · <span className="text-[var(--leaf)]">{epic.totals.verified} verified</span>
                  </span>
                </div>
                {order.error && <p className="text-[11px] text-red-400" role="alert">{order.error}</p>}
                <Swimlanes
                  epic={epic}
                  points={points}
                  onOpenLeaf={(id) => go({ kind: 'story', id })}
                  onOpenFeature={(id) => go({ kind: 'feature', id })}
                  onOrderStories={order.can ? order.orderStories : undefined}
                  onOrderFeatures={order.can ? (branchIds) => order.orderFeatures(epic.id, branchIds) : undefined}
                />
              </section>
            ))}
          </>
        )}

        {itemOpen && (
          <div className="rounded-lg border border-[var(--bark-700)] bg-[var(--bark-900)] px-3 py-2 shrink-0">
            <Breadcrumbs crumbs={crumbs} />
          </div>
        )}
        {main.kind !== 'board' && unread && <ReadFailed unread={unread} className="p-3" />}

        {main.kind === 'story' && openLeaf && (
          <article className="rounded-lg border border-[var(--bark-700)] bg-[var(--bark-900)] p-4" aria-label={openLeaf.title} data-testid="story-page">
            <div className="mb-3 flex items-start justify-end gap-3">
              {points && <StoryPoints leaf={openLeaf} />}
              <Button small onClick={() => onRoom(storyRoom(openLeaf.id))}>Open its room</Button>
            </div>
            <LeafDetail key={openLeaf.id} leaf={openLeaf} all={leaves} treeId={openBranch?.treeId} tasks={taskCount((tasks.data ?? []).filter((task) => task.leafId === openLeaf.id))} />
            {asking.some((ask) => ask.leafId === openLeaf.id) && <div className="mt-3"><TreeAsks asks={asking.filter((ask) => ask.leafId === openLeaf.id)} /></div>}
            {source.can('run-work') && openBranch?.treeId && STARTABLE.has(openLeaf.status) && (
              <p className="mt-4 text-[11px] text-slate-500" data-testid="story-run-tree">Ready stories are worked in the order you set on the board, with Work them at the top of the page.</p>
            )}
            {openBranch?.treeId && (
              <div className="mt-4">
                <StoryFeed treeId={openBranch.treeId} leaf={openLeaf} />
              </div>
            )}
            <div className="mt-4">
              <StoryTasks tasks={(tasks.data ?? []).filter((task) => task.leafId === openLeaf.id).sort((a, b) => (openLeaf.tasks ?? []).indexOf(a.id) - (openLeaf.tasks ?? []).indexOf(b.id) || byRank(a, b))} />
            </div>
            {project && (
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <div className="rounded border border-[var(--bark-700)] p-2" data-testid="story-code">
                  <RepositoryFiles projectId={project.id} leafId={openLeaf.id} title="Code for this story">
                    {() => <StoryDrops drops={openLeaf.drops ?? []} />}
                  </RepositoryFiles>
                  {!(openLeaf.drops ?? []).length && <p className="text-[11px] text-slate-500">Code dropped here is merged into the story&apos;s checkout, or waits for it if the story has not started.</p>}
                </div>
                <div className="rounded border border-[var(--bark-700)] p-2" data-testid="story-files">
                  <ProjectStoredFiles projectId={project.id} dir={storyFolder(openLeaf.id)} title="Files for this story" />
                </div>
              </div>
            )}
          </article>
        )}
        {main.kind === 'story' && !openLeaf && !nothingRead(unread) && reading && <Reading label="Opening the story…" className="p-3" />}
        {main.kind === 'story' && !openLeaf && settled &&<p className="p-3 text-[12px] text-slate-500">This story is no longer on the board.</p>}

        {main.kind === 'feature' && openFeature && openEpic && (
          <article className="rounded-lg border border-[var(--bark-700)] bg-[var(--bark-900)] p-4 space-y-3" aria-label={openFeature.title} data-testid="feature-page">
            <div className="space-y-1">
              <div className="flex justify-end"><Button small onClick={() => onRoom(epicRoom(openFeature.id))}>Open its room</Button></div>
              <h2 className="text-2xl font-bold text-slate-100 break-words">{openFeature.title}</h2>
              <p className="text-[12px] text-slate-500">{openFeature.total} {openFeature.total === 1 ? 'story' : 'stories'} · {openFeature.columns.verified.length} verified · {openFeature.columns.failed.length} failed</p>
            </div>
            <Swimlanes
              epic={featureOnly(openEpic, openFeature)}
              points={points}
              selectedFeatureId={openFeature.id}
              onOpenLeaf={(id) => go({ kind: 'story', id })}
              onOpenFeature={(id) => go({ kind: 'feature', id })}
              onOrderStories={order.can ? order.orderStories : undefined}
            />
            {order.error && <p className="text-[11px] text-red-400" role="alert">{order.error}</p>}
            {source.can('delete-work') && <FeatureDelete key={openFeature.id} branchId={openFeature.id} title={openFeature.title} onDeleted={() => go({ kind: 'board' })} />}
          </article>
        )}
        {main.kind === 'feature' && !openFeature && !nothingRead(unread) && reading && <Reading label="Opening the epic…" className="p-3" />}
        {main.kind === 'feature' && !openFeature && settled &&<p className="p-3 text-[12px] text-slate-500">This epic is no longer on the board.</p>}
      </div>

    </div>
  )
}

export default ProjectBoard
