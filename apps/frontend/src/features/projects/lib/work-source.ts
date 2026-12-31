import { createContext, useContext } from 'react'
import { canOn, useCan, type Permitted } from '../../platform'
import type { ProjectAction } from '../shared'
import type { QueryKey } from '@tanstack/react-query'
import { listBranches, listLeaves, listTrees, getTreeRun, orderFeatures, orderStories, type TreeRunStatus } from '../api/grove'
import { acceptTask, dropTask, listTasks, type EngineTask, type RunEnding } from '../../engine'
import { getRunDrawing, getWorkedBy, listStoryEndings, type RunDrawing, type WorkedBy } from '../api/story-reads'
import { listReleases, type ReleaseList } from '../../releases'
import { listProjectRuns, listProjects } from '../api/projects'
import { readRunsUnder } from '../../engine'
import { listTreePlans } from '../api/plans'
import type { PlanProposal } from '@koala/harness-types'
import type { Branch } from '../types/grove'
import type { TurnLogEntry } from '../../engine'
import type { Leaf } from './leaf-types'
import type { PipelineRun } from '../components/PipelineRunRow'
import type { LinkedProject } from '../components/Workspace/BuildsDeploysPanel'
import type { WorkTree } from '../hooks/useProjectWork'

export type WorkPower = 'change-work' | 'change-files' | 'run-work' | 'delete-work' | 'threads' | 'story-code' | 'see-owners-records' | 'answer-runs' | 'decide-tasks'

const PROJECT_WORK: readonly WorkPower[] = ['change-work', 'run-work']

export const projectWorkSource = (source: WorkSource, project: Permitted<ProjectAction> | undefined): WorkSource =>
  ({ ...source, can: (power) => source.can(power) || (PROJECT_WORK.includes(power) && canOn(project, 'work')) })

export interface WorkSource {
  key: readonly unknown[]
  pushed: boolean
  can(power: WorkPower): boolean
  listTrees(): Promise<WorkTree[]>
  listBranches(): Promise<Branch[]>
  listLeaves(): Promise<Leaf[]>
  listProjects(): Promise<LinkedProject[]>
  listTasks(): Promise<EngineTask[]>
  listTreePlans(treeId: string): Promise<PlanProposal[]>
  listReleases(projectId: string): Promise<ReleaseList>
  listProjectRuns(projectId: string): Promise<PipelineRun[]>
  getTreeRun(treeId: string): Promise<TreeRunStatus>
  readRunsUnder(turnId: string, after: number, under: string, alone?: boolean): Promise<{ entries: TurnLogEntry[]; through: number }>
  getRunDrawing(turnId: string, runId: string): Promise<RunDrawing>
  getWorkedBy(treeId: string): Promise<WorkedBy>
  listRunEndings(turnId: string, runIds: readonly string[]): Promise<RunEnding[]>
  orderStories(branchId: string, leafIds: readonly string[]): Promise<void>
  orderFeatures(treeId: string, branchIds: readonly string[]): Promise<void>
  acceptTask(taskId: string): Promise<void>
  dropTask(taskId: string): Promise<void>
}

export const localWorkSourceFor = (uses: boolean): WorkSource => ({
  key: [],
  pushed: true,
  can: () => uses,
  listTrees: () => listTrees() as Promise<WorkTree[]>,
  listBranches,
  listLeaves,
  listProjects: () => listProjects<LinkedProject>(),
  listTasks,
  listTreePlans,
  listReleases,
  listProjectRuns: (projectId) => listProjectRuns<PipelineRun>(projectId),
  getTreeRun,
  readRunsUnder,
  getRunDrawing,
  getWorkedBy,
  listRunEndings: listStoryEndings,
  orderStories,
  orderFeatures,
  acceptTask,
  dropTask,
})

const OWNERS_WORK = localWorkSourceFor(true)
const READERS_WORK = localWorkSourceFor(false)

export const WorkSourceContext = createContext<WorkSource | undefined>(undefined)

export const useWorkSource = (): WorkSource => {
  const given = useContext(WorkSourceContext)
  const uses = useCan()('use')
  return given ?? (uses ? OWNERS_WORK : READERS_WORK)
}

export const keyedBy = (source: Pick<WorkSource, 'key'>, key: QueryKey): QueryKey => (source.key.length ? [...source.key, ...key] : key)
