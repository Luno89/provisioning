import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { errorMessage } from '../../../../api/client'
import { unreadOf } from '../../../../shared/lib/unread'
import ReadFailed from '../../../../shared/components/ReadFailed'
import { getProjectRoles, GRANTABLE_PROJECT_ACTIONS, peopleKeys, saveProjectRoles, type ProjectRole } from '../../api/people'
import { ACTION_SAID, madeDefault, newRole, toggled } from '../../lib/project-roles'

const rowButton = 'rounded-md border border-[var(--bark-700)] px-2 py-0.5 text-[11px] text-slate-300 hover:text-slate-100 disabled:opacity-40'

function RoleEditor({ role, only, onChange, onDefault, onRemove }: {
  role: ProjectRole
  only: boolean
  onChange: (role: ProjectRole) => void
  onDefault: () => void
  onRemove: () => void
}) {
  const named = role.name || 'the new role'
  return (
    <fieldset aria-label={named} className="space-y-2 rounded-md border border-[var(--bark-700)] p-2">
      <div className="flex items-center gap-2">
        <input
          aria-label={`Name of ${named}`}
          placeholder="Name of the role"
          value={role.name}
          onChange={(event) => onChange({ ...role, name: event.target.value })}
          className="flex-1 rounded-md border border-[var(--bark-700)] bg-transparent px-2 py-1 text-[12px] text-slate-200"
        />
        <button type="button" className={rowButton} aria-label={`Remove ${named}`} disabled={only || role.default === true} onClick={onRemove}>Remove</button>
      </div>
      <div className="grid grid-cols-2 gap-1">
        {GRANTABLE_PROJECT_ACTIONS.map((action) => (
          <label key={action} className="flex items-center gap-1.5 text-slate-300">
            <input type="checkbox" checked={role.actions.includes(action)} onChange={() => onChange(toggled(role, action))} />
            {ACTION_SAID[action]}
          </label>
        ))}
      </div>
      <label className="flex items-center gap-1.5 text-slate-400">
        <input type="radio" name="default-role" checked={role.default === true} onChange={onDefault} />
        Given to people when they join
      </label>
    </fieldset>
  )
}

function RolesForm({ projectId, saved }: { projectId: string; saved: ProjectRole[] }) {
  const queryClient = useQueryClient()
  const [roles, setRoles] = useState<ProjectRole[]>(saved)
  const save = useMutation({
    mutationFn: () => saveProjectRoles(projectId, roles),
    onSuccess: (kept) => { setRoles(kept); queryClient.setQueryData(peopleKeys.roles(projectId), kept) },
  })
  const changed = (id: string, next: ProjectRole) => { save.reset(); setRoles(roles.map((role) => (role.id === id ? next : role))) }

  return (
    <div className="space-y-3" data-testid="project-roles">
      <p className="text-slate-400">Everyone on the project sees it. Only you change its settings and its people.</p>
      {roles.map((role) => (
        <RoleEditor
          key={role.id}
          role={role}
          only={roles.length === 1}
          onChange={(next) => changed(role.id, next)}
          onDefault={() => { save.reset(); setRoles(madeDefault(roles, role.id)) }}
          onRemove={() => { save.reset(); setRoles(roles.filter((held) => held.id !== role.id)) }}
        />
      ))}
      <div className="flex items-center gap-2">
        <button type="button" className={rowButton} onClick={() => { save.reset(); setRoles([...roles, newRole(roles)]) }}>Add a role</button>
        <button type="button" className={`ml-auto ${rowButton}`} disabled={save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Save the roles'}</button>
      </div>
      {save.isSuccess && <p className="text-[11px] text-emerald-300">Saved.</p>}
      {save.error && <p role="alert" className="text-[11px] text-rose-300">{errorMessage(save.error)}</p>}
    </div>
  )
}

export function ProjectRoles({ projectId }: { projectId: string }) {
  const roles = useQuery({ queryKey: peopleKeys.roles(projectId), queryFn: () => getProjectRoles(projectId) })
  const unread = unreadOf({ roles })
  return (
    <>
      {unread && <ReadFailed unread={unread} />}
      {roles.data && <RolesForm projectId={projectId} saved={roles.data} />}
    </>
  )
}
