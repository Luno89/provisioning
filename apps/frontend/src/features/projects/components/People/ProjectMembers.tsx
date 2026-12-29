import { useQuery, useQueryClient } from '@tanstack/react-query'
import ReadFailed from '../../../../shared/components/ReadFailed'
import { unreadOf } from '../../../../shared/lib/unread'
import { useSocketEvent } from '../../../platform'
import { listProjectMembers, peopleKeys, PROJECT_PEOPLE_CHANGED } from '../../api/people'
import Reading from '../Reading'

export function ProjectMembers({ projectId }: { projectId: string }) {
  const client = useQueryClient()
  const key = peopleKeys.members(projectId)
  const members = useQuery({ queryKey: key, queryFn: () => listProjectMembers(projectId) })
  useSocketEvent(PROJECT_PEOPLE_CHANGED, () => { void client.invalidateQueries({ queryKey: key }) })
  const unread = unreadOf({ 'people on this project': members })
  return (
    <div data-testid="project-members">
      {unread && <ReadFailed unread={unread} />}
      {members.isPending && <Reading label="Reading who is on it…" />}
      {members.data && (
        <ul className="space-y-1.5 text-[13px]">
          <li className="flex flex-wrap items-baseline gap-x-2">
            <span className="min-w-0 break-all text-slate-200">{members.data.owner.email}</span>
            <span className="text-xs text-slate-400">Owner</span>
          </li>
          {members.data.members.map((member) => (
            <li key={member.personId} className="flex flex-wrap items-baseline gap-x-2">
              <span className="min-w-0 break-all text-slate-200">{member.email}</span>
              <span className="text-xs text-slate-400">{member.role ?? 'A role this project no longer keeps'}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export default ProjectMembers
