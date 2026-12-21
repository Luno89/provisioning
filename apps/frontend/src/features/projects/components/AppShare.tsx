import type { ReactNode } from 'react'
import { useMutation } from '@tanstack/react-query'
import { errorMessage } from '../../../api/client'
import { removeFromApp, setAppRole, withdrawAppInvite, type KoalaInvite, type ShareableApp } from '../api/people'

const when = (at: string): string => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

const rowButton = 'rounded-md border border-[var(--bark-700)] px-2 py-0.5 text-[11px] text-slate-300 hover:text-slate-100 disabled:opacity-40'

export function AppRoleSelect({ label, app, value, disabled, onPick }: { label: string; app: ShareableApp; value: string; disabled: boolean; onPick: (as: string) => void }) {
  return (
    <select aria-label={label} value={value} disabled={disabled} onChange={(event) => onPick(event.target.value)} className="rounded-md border border-[var(--bark-700)] bg-transparent px-1 py-0.5 text-[11px] text-slate-200">
      {!app.choices.includes(value) && <option value={value}>{value}, a role {app.name} no longer has</option>}
      {app.choices.map((role) => <option key={role} value={role}>{role === app.normal ? `${role} (normal)` : role}</option>)}
    </select>
  )
}

export function ShareRow({ name, joinedAt, removeLabel, removing, onRemove, failed, children }: { name: string; joinedAt: string; removeLabel: string; removing: boolean; onRemove: () => void; failed: unknown; children: ReactNode }) {
  return (
    <li className="flex flex-wrap items-center gap-2">
      <span className="text-slate-200">{name}</span>
      {children}
      <span className="text-slate-500">joined {when(joinedAt)}</span>
      <button type="button" className={`ml-auto ${rowButton}`} aria-label={removeLabel} disabled={removing} onClick={onRemove}>Remove</button>
      {failed ? <p role="alert" className="w-full text-[11px] text-rose-300">{errorMessage(failed)}</p> : null}
    </li>
  )
}

export function OnApp({ email, personId, held, shareable, onChanged }: { email: string; personId: string; held: { app: string; name: string; as: string; joinedAt: string }; shareable: ShareableApp | undefined; onChanged: () => void }) {
  const give = useMutation({ mutationFn: (as: string) => setAppRole(held.app, personId, as), onSettled: onChanged })
  const remove = useMutation({ mutationFn: () => removeFromApp(held.app, personId), onSettled: onChanged })
  return (
    <ShareRow name={held.name} joinedAt={held.joinedAt} removeLabel={`Remove ${email} from ${held.name}`} removing={remove.isPending} onRemove={() => remove.mutate()} failed={give.error ?? remove.error}>
      {shareable
        ? <AppRoleSelect label={`Role of ${email} on ${held.name}`} app={shareable} value={held.as} disabled={give.isPending} onPick={(as) => give.mutate(as)} />
        : <span className="text-slate-400">{held.as}</span>}
    </ShareRow>
  )
}

export function WaitingInvite({ invite, said, onChanged }: { invite: Extract<KoalaInvite, { app: string }>; said: string; onChanged: () => void }) {
  const withdraw = useMutation({ mutationFn: () => withdrawAppInvite(invite.app, invite.id), onSettled: onChanged })
  return (
    <li className="flex flex-wrap items-center gap-2">
      <span className="text-slate-200">{invite.email}</span>
      <span className="text-slate-500">{said}, waiting, expires {when(invite.expiresAt)}</span>
      <button type="button" className={`ml-auto ${rowButton}`} aria-label={`Withdraw the invite to ${invite.email}`} disabled={withdraw.isPending} onClick={() => withdraw.mutate()}>Withdraw</button>
      {withdraw.isError && <p role="alert" className="w-full text-[11px] text-rose-300">{errorMessage(withdraw.error)}</p>}
    </li>
  )
}
