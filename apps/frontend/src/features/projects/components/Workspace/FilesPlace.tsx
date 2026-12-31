import { useQuery } from '@tanstack/react-query'
import { listLocalAgentDevices, localAgentKeys } from '../../../machines'
import ReadFailed from '../../../../shared/components/ReadFailed'
import { nothingRead, unreadOf } from '../../../../shared/lib/unread'
import Reading from '../Reading'

export function FilesPlace({ folder }: { folder: { deviceId: string; path?: string } }) {
  const read = useQuery({ queryKey: localAgentKeys.list(), queryFn: listLocalAgentDevices })
  const unread = unreadOf({ machines: read })
  if (nothingRead(unread)) return <ReadFailed unread={unread} />
  if (!read.data) return <Reading label="Reading your machines…" />
  const machine = read.data.find((device) => device.id === folder.deviceId)
  return (
    <div className="space-y-1.5" data-testid="files-place">
      {unread && <ReadFailed unread={unread} />}
      {machine ? (
        <p className="text-slate-400">
          The Files page reads and changes <span className="font-mono text-slate-200">{folder.path ? `${machine.rootDir}/${folder.path}` : machine.rootDir}</span> on {machine.name}.
          {' '}Koala's own work does not go into that folder: it goes to a repository Koala keeps for the plan.
        </p>
      ) : (
        <p className="text-slate-400">Its files are in a folder on a machine that is no longer among yours, so the Files page cannot read them.</p>
      )}
    </div>
  )
}
