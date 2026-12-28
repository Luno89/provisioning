import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { errorMessage } from '../../../api/client'
import { useSocketEvent } from '../../platform'
import { listKoalaPeople, peopleKeys, PROJECT_PEOPLE_CHANGED, shareApp, type KoalaInvite } from '../api/people'
import { InviteForm } from './Settings/PersonRole'
import { AppRoleSelect, OnApp, WaitingInvite } from './AppShare'
import { unreadOf } from '../../../shared/lib/unread'
import ReadFailed from '../../../shared/components/ReadFailed'

export function AppPeople({ app, name }: { app: string; name: string }) {
  const queryClient = useQueryClient()
  const key = peopleKeys.everyone()
  const everyone = useQuery({ queryKey: key, queryFn: listKoalaPeople })
  const reread = () => { void queryClient.invalidateQueries({ queryKey: key }) }
  useSocketEvent(PROJECT_PEOPLE_CHANGED, reread)
  const [picked, setPicked] = useState('')
  const shareable = everyone.data?.apps.find((one) => one.app === app)
  const as = picked || shareable?.normal || ''
  const invite = useMutation({ mutationFn: (address: string) => shareApp(app, address, as), onSuccess: reread })

  const unread = unreadOf({ people: everyone })
  const failed = unread && <ReadFailed unread={unread} />
  if (!everyone.data) return failed
  if (!shareable) return <>{failed}<p className="text-sm text-slate-400">{name} does not sign people in through root, so it cannot be shared.</p></>
  const reaching = everyone.data.people.flatMap((person) => person.apps.filter((held) => held.app === app).map((held) => ({ person, held })))
  const waiting = everyone.data.invites.filter((one): one is Extract<KoalaInvite, { app: string }> => 'app' in one && one.app === app)

  return (
    <div className="space-y-3" data-testid="app-people">
      <h4 className="text-sm font-semibold text-white">People</h4>
      {failed}
      {reaching.length === 0 && waiting.length === 0 && <p className="text-sm text-slate-400">{name} is not shared with anyone yet.</p>}
      {reaching.map(({ person, held }) => (
        <div key={person.personId} role="group" aria-label={person.email} className="space-y-1 rounded-md border border-[var(--bark-700)] p-2 text-[12px]">
          <span className="font-semibold text-slate-100">{person.email}</span>
          <ul>
            {'joinedAt' in held
              ? <OnApp email={person.email} personId={person.personId} held={held} shareable={shareable} onChanged={reread} />
              : <li className="text-slate-400">{held.as}, with {person.projects.find((project) => project.projectId === held.projectId)!.name}</li>}
          </ul>
        </div>
      ))}
      {waiting.length > 0 && (
        <ul className="space-y-1 text-[12px]">
          {waiting.map((one) => <WaitingInvite key={one.id} invite={one} said={`invited as ${one.as}`} onChanged={reread} />)}
        </ul>
      )}
      <InviteForm pending={invite.isPending} sent={invite.data} onInvite={(address, done) => invite.mutate(address, { onSuccess: done })}>
        <AppRoleSelect label={`Role to give them on ${name}`} app={shareable} value={as} disabled={invite.isPending} onPick={setPicked} />
      </InviteForm>
      {invite.isError && <p role="alert" className="text-[11px] text-rose-300">{errorMessage(invite.error)}</p>}
    </div>
  )
}
