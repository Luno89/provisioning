import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { errorMessage, isMissing } from '../../../../api/client'
import { unreadOf } from '../../../../shared/lib/unread'
import ReadFailed from '../../../../shared/components/ReadFailed'
import { useSocketEvent } from '../../../platform'
import { getProjectRoles, inviteToProject, listProjectPeople, peopleKeys, PROJECT_PEOPLE_CHANGED, removeFromProject, setPersonRole, withdrawInvite, type InviteSent, type ProjectShare } from '../../api/people'
import { ownTouches, roleHeld } from '../../lib/project-roles'

const when =(at: string): string => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

const rowButton = 'rounded-md border border-[var(--bark-700)] px-2 py-0.5 text-[11px] text-slate-300 hover:text-slate-100 disabled:opacity-40'

function NotEmailed({ sent }: { sent: InviteSent }) {
  if (sent.emailed) return null
  return (
    <div className="mt-2 space-y-1 text-[11px]">
      <p className="text-amber-300">The email did not go: {sent.why ?? 'root did not say why'}. Send them this link yourself:</p>
      <code className="block break-all text-slate-300">{sent.link}</code>
    </div>
  )
}

export function ProjectPeople({ projectId }: { projectId: string }) {
  const queryClient = useQueryClient()
  const key = peopleKeys.of(projectId)
  const people = useQuery({ queryKey: key, queryFn: () => listProjectPeople(projectId) })
  const reread = () => queryClient.invalidateQueries({ queryKey: key })
  useSocketEvent(PROJECT_PEOPLE_CHANGED, () => { void reread() })
  const [email, setEmail] = useState('')
  const invite = useMutation({ mutationFn: (address: string) => inviteToProject(projectId, address), onSuccess: () => { setEmail(''); void reread() } })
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
              {roles.data && (
                <select
                  aria-label={`Role of ${member.email}`}
                  value={roleHeld(roles.data, member)?.id ?? ''}
                  disabled={give.isPending}
                  onChange={(event) => give.mutate({ personId: member.personId, share: { as: event.target.value, ...(member.plus ? { plus: member.plus } : {}), ...(member.minus ? { minus: member.minus } : {}) } })}
                  className="rounded-md border border-[var(--bark-700)] bg-transparent px-1 py-0.5 text-[11px] text-slate-200"
                >
                  {!roleHeld(roles.data, member) && <option value="">A role this project no longer keeps</option>}
                  {roles.data.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}
                </select>
              )}
              {ownTouches(member) && <span className="text-slate-500">{ownTouches(member)}</span>}
              <button type="button" className={`ml-auto ${rowButton}`} aria-label={`Remove ${member.email}`} disabled={remove.isPending} onClick={() => remove.mutate(member.personId)}>Remove</button>
            </li>
          ))}
          {people.data.invites.map((waiting) => (
            <li key={waiting.id} className="flex items-center gap-2">
              <span className="text-slate-200">{waiting.email}</span>
              <span className="text-slate-500">waiting, expires {when(waiting.expiresAt)}</span>
              <button type="button" className={`ml-auto ${rowButton}`} aria-label={`Withdraw the invite to ${waiting.email}`} disabled={withdraw.isPending} onClick={() => withdraw.mutate(waiting.id)}>Withdraw</button>
            </li>
          ))}
        </ul>
      )}
      {!people.isError && (
        <form className="flex items-center gap-2" onSubmit={(event) => { event.preventDefault(); if (email.trim()) invite.mutate(email.trim()) }}>
          <input
            type="email"
            aria-label="Email address to invite"
            placeholder="name@example.com"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className="flex-1 rounded-md border border-[var(--bark-700)] bg-transparent px-2 py-1 text-[12px] text-slate-200"
          />
          <button type="submit" className={rowButton} disabled={invite.isPending || !email.trim()}>{invite.isPending ? 'Inviting…' : 'Invite'}</button>
        </form>
      )}
      {invite.data && <NotEmailed sent={invite.data} />}
      {failed && <p role="alert" className="text-[11px] text-rose-300">{errorMessage(failed)}</p>}
    </div>
  )
}
