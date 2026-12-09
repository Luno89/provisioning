import type { PipelineRun } from '../components/PipelineRunRow'

export interface BuildActions {
  buildAgain: boolean
  askAgain: boolean
  withdraw: boolean
}

const latestOf = (run: PipelineRun, runs: readonly PipelineRun[]): PipelineRun | undefined =>
  runs.filter((one) => one.commitSha === run.commitSha).sort((a, b) => (b.attempt ?? 0) - (a.attempt ?? 0))[0]

export function buildActionsOf(run: PipelineRun, runs: readonly PipelineRun[]): BuildActions {
  const mayBuild = run.can?.includes('build') === true
  const refused = mayBuild && Boolean(run.refused)
  return {
    buildAgain: mayBuild && run.status === 'failed' && latestOf(run, runs)?.id === run.id,
    askAgain: refused,
    withdraw: refused,
  }
}
