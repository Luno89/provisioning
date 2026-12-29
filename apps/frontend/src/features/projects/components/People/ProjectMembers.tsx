import { useQuery } from '@tanstack/react-query'
import ReadFailed from '../../../../shared/components/ReadFailed'
import { firstUnread, unreadOf } from '../../../../shared/lib/unread'
import { engineKeys } from '../../../engine'
import { useProjectMembers } from '../../hooks/useProjectMembers'
import { useProjectWork } from '../../hooks/useProjectWork'
import { hereAndNot, koalaAtWork, type PersonAway, type PersonHere } from '../../lib/here'
import { keyedBy, useWorkSource } from '../../lib/work-source'
import Reading from '../Reading'

const HEADING = 'mb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500'

function Row({ name, about, last }: { name: string; about: string; last?: string | undefined }) {
  return (
    <li className="flex flex-wrap items-baseline gap-x-2">
      <span className="min-w-0 break-all text-slate-200">{name}</span>
      <span className="text-xs text-slate-400">{about}</span>
      {last && <span className="text-xs text-slate-500">{last}</span>}
    </li>
  )
}

const personRow = (person: PersonHere | PersonAway) => <Row key={person.personId} name={person.email} about={person.role} last={'last' in person ? person.last : undefined} />

export function ProjectMembers({ projectId }: { projectId: string }) {
  const source = useWorkSource()
  const members = useProjectMembers(projectId)
  const { projectTrees, branches, leaves, reading, unread: workUnread } = useProjectWork({ projectId })
  const epics = new Set(branches.filter((branch) => projectTrees.some((tree) => tree.id === branch.treeId)).map((branch) => branch.id))
  const stories = leaves.filter((leaf) => epics.has(leaf.branchId))
  const seesTasks = source.can('see-owners-records')
  const tasks = useQuery({ queryKey: keyedBy(source, engineKeys.tasks()), queryFn: source.listTasks, enabled: seesTasks })
  const unread = firstUnread(unreadOf({ 'people on this project': members }), workUnread, unreadOf({ tasks }))
  const knowsWork = !reading && !workUnread && (!seesTasks || tasks.isSuccess)
  const people = members.data ? hereAndNot(members.data) : undefined
  return (
    <div data-testid="project-members">
      {unread && <ReadFailed unread={unread} />}
      {members.isPending && <Reading label="Reading who is on it…" />}
      {people && (
        <div className="space-y-3 text-[13px]">
          <div>
            <h3 className={HEADING}>Here now</h3>
            <ul aria-label="Here now" className="space-y-1.5">
              {people.here.map(personRow)}
              {knowsWork && <Row name="Koala" about={koalaAtWork(stories, tasks.data)} />}
            </ul>
          </div>
          {people.away.length > 0 && (
            <div>
              <h3 className={HEADING}>Not here</h3>
              <ul aria-label="Not here" className="space-y-1.5">{people.away.map(personRow)}</ul>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export default ProjectMembers
