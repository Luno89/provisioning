import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { serverError } from '../../../../api/client'
import { listProjects, patchProject, projectKeys } from '../../api/projects.js'
import { listLocalAgentDevices, localAgentKeys, type LocalAgentDevice } from '../../../machines'
import { nothingRead, unreadOf } from '../../../../shared/lib/unread'
import ReadFailed from '../../../../shared/components/ReadFailed'

export interface TargetedProject {
  id: string
  name: string
  executionTarget?: { kind: 'k8s' } | { kind: 'local-device'; deviceId: string; path?: string } | undefined
}

export function ExecutionTarget({ project }: { project: TargetedProject }) {
  const qc = useQueryClient()
  const machinesRead = useQuery<LocalAgentDevice[]>({
    queryKey: localAgentKeys.list(),
    queryFn: listLocalAgentDevices,
  })
  const projectsRead = useQuery<TargetedProject[]>({
    queryKey: projectKeys.list(),
    queryFn: () => listProjects<TargetedProject>(),
  })
  const targetsUnread = unreadOf({ machines: machinesRead, projects: projectsRead })
  const machines = machinesRead.data ?? []
  const claimedBy = (deviceId: string) => (projectsRead.data ?? []).find((p) =>
    p.id !== project.id && p.executionTarget?.kind === 'local-device' && p.executionTarget.deviceId === deviceId
    && (p.executionTarget.path ?? '') === '')
  const currentDeviceId = project.executionTarget?.kind === 'local-device' ? project.executionTarget.deviceId : ''

  const setDevice = useMutation({
    mutationFn: (deviceId: string) => patchProject(project.id, { executionTargetDeviceId: deviceId }),
    onSuccess: () => qc.invalidateQueries({ queryKey: projectKeys.list() }),
  })

  return (
    <div className="space-y-1.5">
      <p className="text-slate-400">Koala's work on this project runs in a sandbox on the cluster, or on one of your machines.</p>
      {targetsUnread && <ReadFailed unread={targetsUnread} />}
      {!nothingRead(targetsUnread) && <select
        aria-label="Execution target"
        value={currentDeviceId}
        onChange={(e) => setDevice.mutate(e.target.value)}
        disabled={setDevice.isPending}
        className="w-full bg-[var(--bark-950)] border border-[var(--bark-700)] rounded-md px-2 py-1.5 text-[12px] text-slate-200 disabled:opacity-50"
      >
        <option value="">Sandboxed cluster (default)</option>
        {machines.map((d) => {
          const claim = claimedBy(d.id)
          return (
            <option key={d.id} value={d.id} disabled={Boolean(claim)}>
              {d.name}{d.online ? '' : ' (offline)'}{claim ? ` — in use by ${claim.name}` : ''}
            </option>
          )
        })}
      </select>}
      {setDevice.isError && (
        <p className="text-[11px] text-rose-400">
          {serverError(setDevice.error) || 'Could not update the execution target.'}
        </p>
      )}
    </div>
  )
}

export default ExecutionTarget
