import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { errorMessage, isMissing } from '../../../../api/client'
import { unreadOf } from '../../../../shared/lib/unread'
import ReadFailed from '../../../../shared/components/ReadFailed'
import { useSocketEvent } from '../../../platform'
import { getProjectRoles, inviteToProject, listProjectPeople, peopleKeys, PROJECT_PEOPLE_CHANGED, removeFromProject, setPersonRole, withdrawInvite, type ProjectShare } from '../../api/people'
import { ownTouches } from '../../lib/project-roles'
import { InviteForm, RoleSelect } from './PersonRole'

const when =(at: string): string => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

const rowButton = 'rounded-md border border-[var(--bark-700)] px-2 py-0.5 text-[11px] text-slate-300 hover:text-slate-100 disabled:opacity-40'

export function ProjectPeople({ projectId }: { projectId: string }) {
  const queryClient = useQueryClient()
  const key = peopleKeys.of(projectId)
  const people = useQuery({ queryKey: key, queryFn: () => listProjectPeople(projectId) })
  const reread = () => queryClient.invalidateQueries({ queryKey: key })
  useSocketEvent(PROJECT_PEOPLE_CHANGED, () => { void reread() })
  const [picked, setPicked] = useState<string | undefined>(undefined)
  const invite = useMutation({ mutationFn: (address: string) => inviteToProject(projectId, address, picked), onSuccess: () => { void reread() } })
  const withdraw = useMutation({ mutationFn: (inviteId: string) => withdrawInvite(projectId, inviteId), onSettled: () => { void reread() } })
  const remove = useMutation({ mutationFn: (personId: string) => removeFromProject(projectId, personId), onSettled: () => { void reread() } })
  const roles = useQuery({ queryKey: peopleKeys.roles(projectId), queryFn: () => getProjectRoles(projectId) })
  const give = useMutation({ mutationFn: ({ personId, share }: { personId: string; share: ProjectShare }) => setPersonRole(projectId, personId, share), onSettled: () => { void reread() } })
  const kept = people.isError && isMissing(people.error)
  const failed = (kept ? people.error : undefined) ?? invite.error ?? withdraw.error ?? remove.error ?? give.error
  const unread = kept ? undefined : unreadOf({ 'people on this project': people, roles })

  return (
    <div className="space-y-3" data-testid="project-people">
      {unread && <ReadFailed unread={unread} />}
      {people.data && people.data.members.length === 0 && people.data.invites.length === 0 && (
        <p className="text-slate-400">No one else is on this project yet.</p>
      )}
      {people.data && (people.data.members.length > 0 || people.data.invites.length > 0) && (
        <ul className="space-y-1">
          {people.data.members.map((member) => (
            <li key={member.personId} className="flex flex-wrap items-center gap-2">
              <span className="text-slate-200">{member.email}</span>
              <span className="text-slate-500">joined {when(member.joinedAt)}</span>
              {roles.data && <RoleSelect label={`Role of ${member.email}`} roles={roles.data} share={member} disabled={give.isPending} onPick={(share) => give.mutate({ personId: member.personId, share })} />}
              {ownTouches(member) && <span className="text-slate-500">{ownTouches(member)}</span>}
              <button type="button" className={`ml-auto ${rowButton}`} aria-label={`Remove ${member.email}`} disabled={remove.isPending} onClick={() => remove.mutate(member.personId)}>Remove</button>
            </li>
          ))}
          {people.data.invites.map((waiting) => (
            <li key={waiting.id} className="flex items-center gap-2">
              <span className="text-slate-200">{waiting.email}</span>
              <span className="text-slate-500">waiting{waiting.as ? ` as ${roles.data?.find((role) => role.id === waiting.as)?.name ?? waiting.as}` : ''}, expires {when(waiting.expiresAt)}</span>
              <button type="button" className={`ml-auto ${rowButton}`} aria-label={`Withdraw the invite to ${waiting.email}`} disabled={withdraw.isPending} onClick={() => withdraw.mutate(waiting.id)}>Withdraw</button>
            </li>
          ))}
        </ul>
      )}
      {!kept && (people.data || !people.isError) && <InviteForm pending={invite.isPending} sent={invite.data} onInvite={(address, done) => invite.mutate(address, { onSuccess: done })}>
        {roles.data && roles.data.length > 0 && (
          <select
            aria-label="Role to invite with"
            value={picked ?? roles.data.find((role) => role.default)?.id ?? ''}
            onChange={(event) => setPicked(roles.data.find((role) => role.id === event.target.value && !role.default)?.id)}
            className="rounded-md border border-[var(--bark-700)] bg-transparent px-1 py-1 text-[12px] text-slate-200"
          >
            {roles.data.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}
          </select>
        )}
      </InviteForm>}
      {failed && <p role="alert" className="text-[11px] text-rose-300">{errorMessage(failed)}</p>}
    </div>
  )
}
