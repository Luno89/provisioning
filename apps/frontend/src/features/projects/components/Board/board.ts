import { BOARD_COLUMNS, blockedBy, stateFor, type Leaf, type LeafState } from '../../lib/leaf-types'
import type { EngineTask, RunEnding } from '../../../engine'
import { endingOf, revokedWhy } from '../../../engine'
import type { OdooRelease } from '../../../releases'
import type { TreeAsk } from '../../api/grove'
import type { PipelineRun } from '../PipelineRunRow'
import type { TreeType } from '../../types/grove'
import { versionLabel } from '../../lib/tree-version'

export type Reached = 'live' | 'preview'

export interface Story {
  leaf: Leaf
  state: LeafState
  waitsOn: string[]
  waitsForWorkspace?: string
  workspaceStuck?: string
  asks?: { tool: string; agent?: string | undefined }
  tasks: { done: number; total: number; proposed: number }
  attempts: number
  revoked?: string
  reached?: Reached | undefined
  design?: 'waiting' | 'approved'
}

export interface Feature {
  id: string
  title: string
  priority?: number | undefined
  columns: Record<LeafState, Story[]>
  total: number
}

export interface Epic {
  id: string
  name: string
  version?: string | undefined
  features: Feature[]
  totals: Record<LeafState, number>
  total: number
}

export interface Ranked {
  id: string
  priority?: number | undefined
  createdAt?: string | undefined
}

export function byRank(a: Ranked, b: Ranked): number {
  const first = (a.priority ?? Number.POSITIVE_INFINITY) - (b.priority ?? Number.POSITIVE_INFINITY)
  if (first !== 0 && !Number.isNaN(first)) return first
  return (a.createdAt ?? '').localeCompare(b.createdAt ?? '')
}

export function storiesInOrder(feature: Pick<Feature, 'columns'>): string[] {
  return BOARD_COLUMNS.flatMap((column) => feature.columns[column.id]).map((story) => story.leaf).sort(byRank).map((leaf) => leaf.id)
}

export function storyOrderAfterMove(feature: Pick<Feature, 'columns'>, movedId: string, overId: string): string[] | undefined {
  const order = storiesInOrder(feature)
  const from = order.indexOf(movedId)
  const to = order.indexOf(overId)
  if (from < 0 || to < 0 || from === to) return undefined
  const next = [...order]
  next.splice(from, 1)
  next.splice(to, 0, movedId)
  return next
}

export function featureOrderAfterMove(epic: Pick<Epic, 'features'>, featureId: string, by: -1 | 1): string[] | undefined {
  const order = epic.features.map((feature) => feature.id)
  const from = order.indexOf(featureId)
  const to = from + by
  if (from < 0 || to < 0 || to >= order.length) return undefined
  const next = [...order]
  next.splice(from, 1)
  next.splice(to, 0, featureId)
  return next
}

const emptyColumns = (): Record<LeafState, Story[]> =>
  Object.fromEntries(BOARD_COLUMNS.map((column) => [column.id, []])) as unknown as Record<LeafState, Story[]>

const zero = (): Record<LeafState, number> =>
  Object.fromEntries(BOARD_COLUMNS.map((column) => [column.id, 0])) as unknown as Record<LeafState, number>

export function reachedBy(
  leaf: Pick<Leaf, 'landed' | 'status'>,
  releases: readonly Pick<OdooRelease, 'state' | 'startedAt'>[],
  runs: readonly Pick<PipelineRun, 'startedAt' | 'promotedAt'>[],
): Reached | undefined {
  if (leaf.status !== 'succeeded' || leaf.landed?.outcome !== 'merged') return undefined
  const after = (at: string | undefined) => at !== undefined && at >= leaf.landed!.at
  if (releases.some((release) => release.state === 'live' && after(release.startedAt))) return 'live'
  if (runs.some((run) => run.promotedAt !== undefined && after(run.startedAt))) return 'live'
  if (releases.some((release) => release.state === 'preview' && after(release.startedAt))) return 'preview'
  return undefined
}

export function storyOf(
  leaf: Leaf,
  all: Leaf[],
  tasks: ReadonlyMap<string, Pick<EngineTask, 'status' | 'leafId'>>,
  releases: readonly Pick<OdooRelease, 'state' | 'startedAt'>[],
  runs: readonly Pick<PipelineRun, 'startedAt' | 'promotedAt'>[],
  asked?: Pick<TreeAsk, 'tool' | 'agent'> | undefined,
  endings?: readonly RunEnding[] | undefined,
): Story | undefined {
  const state = stateFor(leaf, all)
  if (!state) return undefined
  const own = (leaf.tasks ?? []).map((id) => tasks.get(id)).filter((task): task is Pick<EngineTask, 'status' | 'leafId'> => task !== undefined && task.status !== 'proposed' && task.status !== 'dropped')
  const proposed = [...tasks.values()].filter((task) => task.leafId === leaf.id && task.status === 'proposed').length
  const revoked = revokedOf(leaf, endings)
  return {
    leaf,
    state,
    waitsOn: leaf.status === 'pending' ? blockedBy(leaf, all).map((other) => other.title) : [],
    ...(leaf.waitingFor ? { waitsForWorkspace: leaf.waitingFor.reason } : {}),
    ...(leaf.waitingFor?.stuck ? { workspaceStuck: leaf.waitingFor.stuck } : {}),
    ...(asked ? { asks: { tool: asked.tool, ...(asked.agent ? { agent: asked.agent } : {}) } } : {}),
    tasks: { done: own.filter((task) => task.status === 'done').length, total: own.length, proposed },
    attempts: leaf.attempts?.length ?? 0,
    ...(revoked ? { revoked } : {}),
    reached: reachedBy(leaf, releases, runs),
  }
}

const revokedOf = (leaf: Leaf, endings: readonly RunEnding[] | undefined): string | undefined =>
  (leaf.runId && leaf.status !== 'succeeded' ? revokedWhy(endingOf(endings, leaf.runId)?.ended) : undefined)

export const storyRunIds = (leaves: readonly Leaf[]): string[] =>
  leaves.filter((leaf) => leaf.runId && leaf.status !== 'succeeded').map((leaf) => leaf.runId!)

export function buildBoard(input: {
  trees: readonly { id: string; name: string; type?: string | undefined; version?: string | undefined }[]
  types?: readonly Pick<TreeType, 'id' | 'versions'>[] | undefined
  branches: readonly { id: string; title: string; treeId?: string | undefined; priority?: number | undefined; createdAt?: string | undefined }[]
  leaves: Leaf[]
  tasks?: readonly EngineTask[] | undefined
  releases?: readonly Pick<OdooRelease, 'state' | 'startedAt'>[] | undefined
  runs?: readonly Pick<PipelineRun, 'startedAt' | 'promotedAt'>[] | undefined
  asking?: readonly TreeAsk[] | undefined
  endings?: readonly RunEnding[] | undefined
  designs?: ReadonlyMap<string, 'waiting' | 'approved'> | undefined
}): Epic[] {
  const tasks = new Map((input.tasks ?? []).map((task) => [task.id, task]))
  const asked = new Map((input.asking ?? []).filter((ask) => ask.leafId).map((ask) => [ask.leafId!, ask]))
  return input.trees.map((tree) => {
    const totals = zero()
    const features = input.branches.filter((branch) => branch.treeId === tree.id).sort(byRank).map((branch): Feature => {
      const columns = emptyColumns()
      for (const leaf of input.leaves.filter((candidate) => candidate.branchId === branch.id).sort(byRank)) {
        const story = storyOf(leaf, input.leaves, tasks, input.releases ?? [], input.runs ?? [], asked.get(leaf.id), input.endings)
        if (!story) continue
        const design = input.designs?.get(leaf.id)
        columns[story.state].push(design ? { ...story, design } : story)
        totals[story.state] += 1
      }
      return { id: branch.id, title: branch.title, ...(branch.priority !== undefined ? { priority: branch.priority } : {}), columns, total: BOARD_COLUMNS.reduce((sum, column) => sum + columns[column.id].length, 0) }
    })
    const version = versionLabel(tree, input.types ?? [])
    return { id: tree.id, name: tree.name, ...(version ? { version } : {}), features, totals, total: features.reduce((sum, feature) => sum + feature.total, 0) }
  })
}

export interface Progress {
  total: number
  done: number
  working: number
  review: number
  points: number
  pointsDone: number
  unestimated: number
}

export interface Lined {
  feature: Feature
  stories: Story[]
}

const NOW_AND_DONE: readonly LeafState[] = ['running', 'claimed', 'failed', 'verified']
const TO_COME: readonly LeafState[] = ['todo', 'blocked']

const storiesOf = (feature: Pick<Feature, 'columns'>): Story[] => BOARD_COLUMNS.flatMap((column) => feature.columns[column.id])

const summed = (stories: readonly Story[]): number => stories.reduce((sum, story) => sum + (story.leaf.points ?? 0), 0)

export function progressOf(features: readonly Pick<Feature, 'columns'>[]): Progress {
  const stories = features.flatMap(storiesOf)
  const inState = (state: LeafState) => stories.filter((story) => story.state === state)
  return {
    total: stories.length,
    done: inState('verified').length,
    working: inState('running').length,
    review: inState('claimed').length,
    points: summed(stories),
    pointsDone: summed(inState('verified')),
    unestimated: stories.filter((story) => story.leaf.points === undefined).length,
  }
}

export function progressLine(progress: Progress): string {
  if (progress.total === 0) return 'No stories yet'
  return [
    `${progress.done} of ${progress.total} ${progress.total === 1 ? 'story' : 'stories'} done`,
    ...(progress.working ? [`${progress.working} being worked`] : []),
    ...(progress.review ? [`${progress.review} for review`] : []),
  ].join(', ')
}

export function backlogOf(epics: readonly Pick<Epic, 'features'>[]): { now: Lined[]; next: Lined[] } {
  const features = epics.flatMap((epic) => epic.features)
  const lined = (pick: (feature: Feature) => Story[]): Lined[] => features.map((feature) => ({ feature, stories: pick(feature) })).filter((line) => line.stories.length > 0)
  return {
    now: lined((feature) => NOW_AND_DONE.flatMap((state) => feature.columns[state])),
    next: lined((feature) => TO_COME.flatMap((state) => feature.columns[state]).sort((a, b) => byRank(a.leaf, b.leaf))),
  }
}

export const unestimated = (epics: readonly Pick<Epic, 'features'>[]): string[] =>
  epics.flatMap((epic) => epic.features).flatMap(storiesOf).filter((story) => story.leaf.points === undefined).map((story) => story.leaf.title)

export function featureOnly(epic: Epic, feature: Feature): Epic {
  const totals = zero()
  for (const column of BOARD_COLUMNS) totals[column.id] = feature.columns[column.id].length
  return { ...epic, features: [feature], totals, total: feature.total }
}

export interface ProjectStatus {
  live?: { commit: string; slot?: 'a' | 'b' | undefined; since?: string | undefined } | undefined
  preview?: OdooRelease | undefined
  preparing?: { commit: string } | undefined
  lastBuild?: { status: PipelineRun['status']; commit: string; at: string; skipped?: string | undefined; held?: string | undefined; error?: string | undefined } | undefined
}

export function projectStatus(releases: readonly OdooRelease[], runs: readonly PipelineRun[]): ProjectStatus {
  const newest = <T extends { startedAt: string }>(items: readonly T[]) => [...items].sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0]
  const live = newest(releases.filter((release) => release.state === 'live'))
  const deployed = newest(runs.filter((run) => run.promotedAt !== undefined))
  const preview = newest(releases.filter((release) => release.state === 'preview'))
  const preparing = newest(releases.filter((release) => release.state === 'preparing' || release.state === 'cutting-over' || release.state === 'rolling-back'))
  const build = newest(runs)
  return {
    ...(live
      ? { live: { commit: live.commit, slot: live.slot, since: live.liveAt ?? live.updatedAt } }
      : deployed ? { live: { commit: deployed.commitSha, since: deployed.promotedAt } } : {}),
    ...(preview ? { preview } : {}),
    ...(preparing ? { preparing: { commit: preparing.commit } } : {}),
    ...(build ? { lastBuild: { status: build.status, commit: build.commitSha, at: build.finishedAt ?? build.startedAt, skipped: build.releaseSkipped, held: build.releaseHeld, error: build.errorMessage } } : {}),
  }
}

export function withOrder<T extends { id: string; priority?: number | undefined }>(items: readonly T[], order: readonly string[]): T[] {
  const at = new Map(order.map((id, index) => [id, index]))
  return items.map((item) => (at.has(item.id) ? { ...item, priority: at.get(item.id)! } : item))
}
