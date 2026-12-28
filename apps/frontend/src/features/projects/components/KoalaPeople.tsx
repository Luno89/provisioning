import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { errorMessage } from '../../../api/client'
import { useSocketEvent } from '../../platform'
import { getProjectRoles, inviteToProject, listKoalaPeople, peopleKeys, PROJECT_PEOPLE_CHANGED, removeFromKoala, removeFromProject, setPersonRole, withdrawInvite, type AppOfPerson, type KoalaPeopleList, type ProjectShare } from '../api/people'
import { listProjects, projectKeys } from '../api/projects'
import { ownTouches } from '../lib/project-roles'
import { InviteForm, RoleSelect } from './Settings/PersonRole'
import { OnApp, ShareRow, WaitingInvite } from './AppShare'
import { unreadOf } from '../../../shared/lib/unread'
import ReadFailed from '../../../shared/components/ReadFailed'

const when = (at: string): string => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

const rowButton = 'rounded-md border border-[var(--bark-700)] px-2 py-0.5 text-[11px] text-slate-300 hover:text-slate-100 disabled:opacity-40'

type Person = KoalaPeopleList['people'][number]

const andList = (names: readonly string[]): string => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)!}` : names.join(''))

function OnProject({ person, project, onChanged }: { person: Person; project: Person['projects'][number]; onChanged: () => void }) {
  const roles = useQuery({ queryKey: peopleKeys.roles(project.projectId), queryFn: () => getProjectRoles(project.projectId) })
  const give = useMutation({ mutationFn: (share: ProjectShare) => setPersonRole(project.projectId, person.personId, share), onSettled: onChanged })
  const remove = useMutation({ mutationFn: () => removeFromProject(project.projectId, person.personId), onSettled: onChanged })
  const unread = unreadOf({ [`roles on ${project.name}`]: roles })
  return (
    <ShareRow name={project.name} joinedAt={project.joinedAt} removeLabel={`Remove ${person.email} from ${project.name}`} removing={remove.isPending} onRemove={() => remove.mutate()} failed={give.error ?? remove.error}>
      {unread && <ReadFailed unread={unread} />}
      {roles.data &&<RoleSelect label={`Role of ${person.email} on ${project.name}`} roles={roles.data} share={project} disabled={give.isPending} onPick={(share) => give.mutate(share)} />}
      {ownTouches(project) && <span className="text-slate-500">{ownTouches(project)}</span>}
    </ShareRow>
  )
}

function PersonRow({ person, shareable, onChanged }: { person: Person; shareable: KoalaPeopleList['apps']; onChanged: () => void }) {
  const [confirming, setConfirming] = useState(false)
  const everywhere = useMutation({ mutationFn: () => removeFromKoala(person.personId), onSettled: onChanged })
  const ownApps = person.apps.filter((app): app is Extract<AppOfPerson, { joinedAt: string }> => 'joinedAt' in app)
  const withProjects = person.apps.filter((app) => 'projectId' in app)
  const names = andList([...person.projects.map((project) => project.name), ...ownApps.map((app) => app.name)])
  return (
    <div role="group" aria-label={person.email} className="space-y-1 rounded-md border border-[var(--bark-700)] p-2">
      <div className="flex items-center gap-2">
        <span className="font-semibold text-slate-100">{person.email}</span>
        {!confirming && <button type="button" className={`ml-auto ${rowButton}`} aria-label={`Remove ${person.email} from everything here`} onClick={() => setConfirming(true)}>Remove from everything</button>}
      </div>
      {confirming && (
        <div className="flex items-center gap-2 text-[11px]">
          <button type="button" className={rowButton} disabled={everywhere.isPending} onClick={() => everywhere.mutate()}>Yes, remove {person.email} from {names}</button>
          <button type="button" className={rowButton} onClick={() => setConfirming(false)}>Keep them</button>
        </div>
      )}
      <ul className="space-y-1">
        {person.projects.map((project) => <OnProject key={project.projectId} person={person} project={project} onChanged={onChanged} />)}
        {ownApps.map((app) => (
          <OnApp key={app.app} email={person.email} personId={person.personId} held={app} shareable={shareable.find((one) => one.app === app.app)} onChanged={onChanged} />
        ))}
      </ul>
      {withProjects.length > 0 && (
        <ul className="space-y-0.5 text-[11px] text-slate-400">
          {withProjects.map((app) => <li key={app.app}>{app.name}: {app.as}</li>)}
        </ul>
      )}
      {everywhere.isError && <p role="alert" className="text-[11px] text-rose-300">{errorMessage(everywhere.error)}</p>}
    </div>
  )
}

export function KoalaPeople() {
  const queryClient = useQueryClient()
  const key = peopleKeys.everyone()
  const everyone = useQuery({ queryKey: key, queryFn: listKoalaPeople })
  const projects = useQuery({ queryKey: projectKeys.list(), queryFn: () => listProjects<{ id: string; name: string }>() })
  const reread = () => { void queryClient.invalidateQueries({ queryKey: key }) }
  useSocketEvent(PROJECT_PEOPLE_CHANGED, reread)
  const [projectId, setProjectId] = useState('')
  const chosen = projectId || projects.data?.[0]?.id || ''
  const invite = useMutation({ mutationFn: (address: string) => inviteToProject(chosen, address), onSuccess: reread })
  const withdraw = useMutation({ mutationFn: ({ project, inviteId }: { project: string; inviteId: string }) => withdrawInvite(project, inviteId), onSettled: reread })
  const failed = invite.error ?? withdraw.error
  const unread = unreadOf({ people: everyone, projects })

  return (
    <div className="space-y-3" data-testid="koala-people">
      <h4 className="text-lg font-bold text-white">People</h4>
      {unread && <ReadFailed unread={unread} />}
      {everyone.data && everyone.data.people.length === 0 && everyone.data.invites.length === 0 && (
        <p className="text-sm text-slate-400">Nothing on this Koala is shared with anyone yet.</p>
      )}
      {everyone.data?.people.map((person) => <PersonRow key={person.personId} person={person} shareable={everyone.data.apps} onChanged={reread} />)}
      {everyone.data && everyone.data.invites.length > 0 && (
        <ul className="space-y-1 text-[12px]">
          {everyone.data.invites.map((waiting) => 'app' in waiting ? (
            <WaitingInvite key={waiting.id} invite={waiting} said={`invited to ${waiting.appName} as ${waiting.as}`} onChanged={reread} />
          ) : (
            <li key={waiting.id} className="flex items-center gap-2">
              <span className="text-slate-200">{waiting.email}</span>
              <span className="text-slate-500">invited to {waiting.projectName}, waiting, expires {when(waiting.expiresAt)}</span>
              <button type="button" className={`ml-auto ${rowButton}`} aria-label={`Withdraw the invite to ${waiting.email}`} disabled={withdraw.isPending} onClick={() => withdraw.mutate({ project: waiting.projectId, inviteId: waiting.id })}>Withdraw</button>
            </li>
          ))}
        </ul>
      )}
      {everyone.data && projects.data && projects.data.length > 0 && (
        <InviteForm pending={invite.isPending} sent={invite.data} onInvite={(address, done) => invite.mutate(address, { onSuccess: done })}>
          <select aria-label="Project to invite them to" value={chosen} onChange={(event) => setProjectId(event.target.value)} className="rounded-md border border-[var(--bark-700)] bg-transparent px-1 py-1 text-[12px] text-slate-200">
            {projects.data.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select>
        </InviteForm>
      )}
      {failed && <p role="alert" className="text-[11px] text-rose-300">{errorMessage(failed)}</p>}
    </div>
  )
}
