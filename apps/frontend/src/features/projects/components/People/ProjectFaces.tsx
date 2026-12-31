import ReadFailed from '../../../../shared/components/ReadFailed'
import { unreadOf } from '../../../../shared/lib/unread'
import { useProjectMembers } from '../../hooks/useProjectMembers'
import { hereAndNot } from '../../lib/here'

const FACE = 'grid h-7 w-7 place-items-center rounded-full border-2 border-[var(--bark-900)] text-[11px] font-semibold uppercase'

export function ProjectFaces({ projectId, onOpen }: { projectId: string; onOpen: () => void }) {
  const members = useProjectMembers(projectId)
  const unread = unreadOf({ 'people on this project': members })
  if (unread) return <ReadFailed unread={unread} />
  if (!members.data) return null
  const { here } = hereAndNot(members.data)
  const names = here.map((person) => person.email)
  return (
    <button type="button" onClick={onOpen} title={[...names, 'Koala'].join(', ')} aria-label={`${here.length + 1} here now: ${names.length ? `${names.join(', ')} and ` : ''}Koala`} className="flex cursor-pointer items-center -space-x-1.5" data-testid="faces">
      {here.map((person) => <span key={person.personId} aria-hidden="true" className={`${FACE} bg-sky-800 text-sky-100`}>{person.email.slice(0, 1)}</span>)}
      <span aria-hidden="true" className={`${FACE} bg-emerald-800 text-emerald-100`}>K</span>
    </button>
  )
}

export default ProjectFaces
