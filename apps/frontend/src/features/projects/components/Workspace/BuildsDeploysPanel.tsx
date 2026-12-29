import { serverError } from '../../../../api/client'
import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Box, ShieldCheck, AlertTriangle, History } from 'lucide-react'
import PipelineLogModal from '../PipelineLogModal.js'
import { PipelineRunRow, type PipelineRun } from '../PipelineRunRow.js'
import { buildActionsOf } from '../../lib/build-actions.js'
import type { ProjectAction } from '../../shared'
import { askBuildAgain, listProjectRuns, withdrawBuild } from '../../api/projects.js'
import { ProjectStatusBadge } from '../StatusBadge.js'
import { ReleasesPanel } from '../../../releases'
import { SignInReveal } from '../../../releases'
import { OpenApp } from '../../../releases'
import { unreadOf } from '../../../../shared/lib/unread'
import ReadFailed from '../../../../shared/components/ReadFailed'

export interface LinkedProject {
  id: string
  name: string
  giteaOwner: string
  giteaRepo: string
  autoDeployOnBuild?: boolean | undefined
  status?: string | undefined
  reason?: string | undefined
  targetClusterId?: string | undefined
  lastBuildStatus?: string | undefined
  executionTarget?: { kind: 'k8s' } | { kind: 'local-device'; deviceId: string; path?: string } | undefined
  usesPoints?: boolean | undefined
  can?: readonly ProjectAction[] | undefined
}

export function BuildsDeploysPanel({ project }: { project: LinkedProject }) {
  const qc = useQueryClient()
  const [logRunId, setLogRunId] = useState<string | null>(null)

  const runsRead = useQuery<PipelineRun[]>({
    queryKey: ['project-runs', project.id],
    queryFn: () => listProjectRuns<PipelineRun>(project.id),
    refetchInterval: (query) => ((query.state.data || []).some((r) => r.status === 'queued' || r.status === 'running') ? 3000 : false),
  })
  const projectRuns = runsRead.data ?? []
  const runsUnread = unreadOf({ builds: runsRead })
  const liveRunId = project.status === 'running'
    ? projectRuns
      .filter((r) => r.deploymentId)
      .sort((a, b) => (b.promotedAt ?? '').localeCompare(a.promotedAt ?? ''))[0]?.id
    : undefined

  const buildAsk = useMutation({
    mutationFn: ({ run, again }: { run: PipelineRun; again: boolean }) => (again ? askBuildAgain(project.id, run.id) : withdrawBuild(project.id, run.id)),
    onSettled: () => qc.invalidateQueries({ queryKey: ['project-runs', project.id] }),
  })

  const rowActions = (run: PipelineRun) => {
    const offered = buildActionsOf(run, projectRuns)
    const again = (one: PipelineRun) => buildAsk.mutate({ run: one, again: true })
    return {
      onAskAgain: offered.askAgain ? again : undefined,
      onWithdraw: offered.withdraw ? (one: PipelineRun) => buildAsk.mutate({ run: one, again: false }) : undefined,
      onBuildAgain: offered.buildAgain ? again : undefined,
    }
  }

  return (
    <div className="overflow-y-auto p-3 space-y-4 font-mono">
      <div className="space-y-2.5">
        <div className="flex items-center gap-2 min-w-0">
          <Box size={14} className="text-blue-400 shrink-0" />
          <span className="text-[11px] font-bold text-slate-200 truncate" title={`${project.giteaOwner}/${project.giteaRepo}`}>
            {project.giteaOwner}/{project.giteaRepo}
          </span>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <ProjectStatusBadge status={project.status} reason={project.reason} />
          {project.autoDeployOnBuild && (
            <span className="text-[10px] text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-1.5 py-0.5 rounded flex items-center gap-1 shrink-0">
              <ShieldCheck size={10} /> auto-deploy
            </span>
          )}
          {project.status === 'running' && <OpenApp projectId={project.id} />}
          {project.status === 'running' && <SignInReveal projectId={project.id} />}
        </div>

        {project.reason && (
          <p className="text-[11px] text-rose-300 bg-rose-950/30 border border-rose-900/40 rounded-md px-2.5 py-2 flex items-start gap-1.5">
            <AlertTriangle size={12} className="shrink-0 mt-0.5 text-rose-400" />
            <span className="break-words">{project.reason}</span>
          </p>
        )}

        <div className="text-[11px] text-slate-400 flex flex-col gap-1 pt-2 border-t border-[var(--bark-800)]/60">
          <span>Cluster: <span className="text-slate-300">{project.targetClusterId || 'default'}</span></span>
          {project.lastBuildStatus && <span>Build: <span className="text-slate-300">{project.lastBuildStatus}</span></span>}
        </div>

      </div>

      <ReleasesPanel projectId={project.id} />

      {runsUnread && <ReadFailed unread={runsUnread} />}

      {projectRuns.length > 0 && (
        <div className="space-y-2">
          <h4 className="text-[10px] font-black uppercase tracking-widest text-slate-500 flex items-center gap-1.5">
            <History size={11} /> Deployment & Change Log
          </h4>
          {buildAsk.isError && <p className="text-[11px] text-rose-300">{serverError(buildAsk.error) || 'Could not ask for that build again.'}</p>}
          <div className="space-y-2">
            {projectRuns.map((r) => (
              <PipelineRunRow key={r.id} run={r} isLive={r.id === liveRunId} onViewLogs={setLogRunId} {...rowActions(r)} />
            ))}
          </div>
        </div>
      )}

      {logRunId && <PipelineLogModal runId={logRunId} onClose={() => setLogRunId(null)} />}
    </div>
  )
}

export default BuildsDeploysPanel
