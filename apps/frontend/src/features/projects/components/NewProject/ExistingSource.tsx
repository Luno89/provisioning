import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { listLocalAgentDevices, localAgentKeys, type LocalAgentDevice } from '../../../machines'
import { unreadOf } from '../../../../shared/lib/unread'
import ReadFailed from '../../../../shared/components/ReadFailed'

interface Cluster {
  id: string
  name: string
}

const label = 'mb-1 block text-xs font-semibold text-slate-300'
const input = 'w-full rounded-md border border-[var(--bark-600)] bg-[var(--bark-900)] px-3 py-2 text-sm text-slate-100 focus:border-[var(--leaf)] focus:outline-none'
const check = 'flex cursor-pointer items-center gap-2.5 text-sm text-slate-300'

export function ExistingSource({ clusters }: { clusters: Cluster[] }) {
  const [deviceId, setDeviceId] = useState('')
  const machinesRead = useQuery<LocalAgentDevice[]>({ queryKey: localAgentKeys.list(), queryFn: listLocalAgentDevices })
  const machines = machinesRead.data ?? []
  const machinesUnread = unreadOf({ machines: machinesRead })

  return (
    <div className="space-y-4" data-testid="existing-source">
      <div>
        <label className={label} htmlFor="new-project-runs-on">Where Koala's work runs</label>
        <select id="new-project-runs-on" name="executionTargetDeviceId" value={deviceId} onChange={(e) => setDeviceId(e.target.value)} className={input}>
          <option value="">Sandboxed cluster (default)</option>
          {machines.map((d) => <option key={d.id} value={d.id}>{d.name}{d.online ? '' : ' (offline)'}</option>)}
        </select>
        {machinesUnread && <ReadFailed unread={machinesUnread} className="mt-1" />}
        {machinesRead.isSuccess && machines.length === 0 && (
          <p className="mt-1 text-xs text-slate-500">No machines registered yet — add one under Machines to run its work there instead.</p>
        )}
      </div>
      {deviceId ? (
        <div>
          <label className={label} htmlFor="new-project-folder">Subfolder on that machine</label>
          <input id="new-project-folder" name="executionTargetPath" className={`${input} font-mono`} placeholder="e.g. apps/second-thing (leave blank for the machine's root)" />
          <p className="mt-1 text-xs text-slate-500">No Gitea repository needed — this project runs directly out of that folder.</p>
        </div>
      ) : (
        <>
          <div>
            <label className={label} htmlFor="new-project-repo">Gitea repository name</label>
            <input id="new-project-repo" name="giteaRepo" required className={`${input} font-mono`} placeholder="e.g. internal-dashboard" />
          </div>
          <label className={check}>
            <input type="checkbox" name="createRepo" defaultChecked />
            <span>Initialize new empty repository on Gitea</span>
          </label>
          <div>
            <label className={label} htmlFor="new-project-cluster">Target cluster</label>
            <select id="new-project-cluster" name="targetClusterId" className={input}>
              <option value="">My own cluster (this machine)</option>
              {clusters.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          <label className={check}>
            <input type="checkbox" name="autoDeployOnBuild" defaultChecked />
            <span>Auto-deploy image on every successful push</span>
          </label>
        </>
      )}
      <label className={check}>
        <input type="checkbox" name="requireApproval" defaultChecked />
        <span>Require my approval before each command on a local machine</span>
      </label>
    </div>
  )
}
