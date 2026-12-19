import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { errorMessage } from '../../../../api/client'
import { useSocketEvent } from '../../../platform'
import { inviteToProject, listProjectPeople, peopleKeys, PROJECT_PEOPLE_CHANGED, removeFromProject, withdrawInvite, type InviteSent } from '../../api/people'

const when = (at: string): string => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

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
  const failed = people.error ?? invite.error ?? withdraw.error ?? remove.error

  return (
    <div className="space-y-3" data-testid="project-people">
      {people.data && people.data.members.length === 0 && people.data.invites.length === 0 && (
        <p className="text-slate-400">No one else is on this project yet.</p>
      )}
      {people.data && (people.data.members.length > 0 || people.data.invites.length > 0) && (
        <ul className="space-y-1">
          {people.data.members.map((member) => (
            <li key={member.personId} className="flex items-center gap-2">
              <span className="text-slate-200">{member.email}</span>
              <span className="text-slate-500">joined {when(member.joinedAt)}</span>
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
