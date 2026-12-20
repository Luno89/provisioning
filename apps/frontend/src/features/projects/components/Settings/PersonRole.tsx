import { useState, type ReactNode } from 'react'
import type { InviteSent, ProjectRole, ProjectShare } from '../../api/people'
import { roleHeld } from '../../lib/project-roles'

const rowButton = 'rounded-md border border-[var(--bark-700)] px-2 py-0.5 text-[11px] text-slate-300 hover:text-slate-100 disabled:opacity-40'

export function RoleSelect({ label, roles, share, disabled, onPick }: { label: string; roles: readonly ProjectRole[]; share: ProjectShare; disabled: boolean; onPick: (share: ProjectShare) => void }) {
  const held = roleHeld(roles, share)
  return (
    <select
      aria-label={label}
      value={held?.id ?? ''}
      disabled={disabled}
      onChange={(event) => onPick({ as: event.target.value, ...(share.plus ? { plus: share.plus } : {}), ...(share.minus ? { minus: share.minus } : {}) })}
      className="rounded-md border border-[var(--bark-700)] bg-transparent px-1 py-0.5 text-[11px] text-slate-200"
    >
      {!held && <option value="">A role this project no longer keeps</option>}
      {roles.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}
    </select>
  )
}

function NotEmailed({ sent }: { sent: InviteSent }) {
  if (sent.emailed) return null
  return (
    <div className="mt-2 space-y-1 text-[11px]">
      <p className="text-amber-300">The email did not go: {sent.why ?? 'root did not say why'}. Send them this link yourself:</p>
      <code className="block break-all text-slate-300">{sent.link}</code>
    </div>
  )
}

export function InviteForm({ pending, sent, onInvite, children }: { pending: boolean; sent: InviteSent | undefined; onInvite: (email: string, done: () => void) => void; children?: ReactNode }) {
  const [email, setEmail] = useState('')
  return (
    <>
      <form className="flex items-center gap-2" onSubmit={(event) => { event.preventDefault(); if (email.trim()) onInvite(email.trim(), () => setEmail('')) }}>
        <input
          type="email"
          aria-label="Email address to invite"
          placeholder="name@example.com"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          className="flex-1 rounded-md border border-[var(--bark-700)] bg-transparent px-2 py-1 text-[12px] text-slate-200"
        />
        {children}
        <button type="submit" className={rowButton} disabled={pending || !email.trim()}>{pending ? 'Inviting…' : 'Invite'}</button>
      </form>
      {sent && <NotEmailed sent={sent} />}
    </>
  )
}
