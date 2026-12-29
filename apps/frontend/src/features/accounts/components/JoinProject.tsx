import { useMutation, useQuery } from '@tanstack/react-query'
import { Loader2, Users } from 'lucide-react'
import { errorMessage } from '../../../api/client'
import { getInvitation, joinKeys, joinProject } from '../api'
import { forgetJoin, rememberJoin } from '../lib/pending-join'
import type { Invitation, Joined } from '../types'
import { openProjectUrl } from '../lib/open-project'

const ENDED: Readonly<Record<Exclude<Invitation['state'], 'open'>, string>> = {
  used: 'This invite has already been used; ask whoever sent it for a new one. The projects you are on are on your home page.',
  expired: 'This invite has expired; ask whoever sent it for a new one.',
  withdrawn: 'This invite was withdrawn; ask whoever sent it for a new one.',
  hub: 'This invite was for the hub, which is gone.',
}

const sameAddress = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase()

const button = 'rounded-md border border-[var(--bark-600)] px-3 py-1.5 text-[13px] text-slate-200 hover:bg-[var(--bark-700)] disabled:opacity-50'

const opening = 'inline-block rounded-md bg-[var(--leaf-stem)] px-3 py-1.5 text-[13px] font-medium text-white'

function Opened({ joined }: { joined: Joined }) {
  if ('projectId' in joined) return <a href={openProjectUrl(joined.projectId)} className={opening}>Open {joined.projectName}</a>
  if (joined.address) return <a href={joined.address} className={opening}>Open {joined.appName}</a>
  return <p className="text-[13px] text-slate-300">{joined.appName} has no address yet; it opens from your home page once its owner exposes it.</p>
}

type JoinViewer =
  | { user: null; onSignIn: () => void }
  | { user: { id: string; email: string }; onSignOut: () => void }

export function JoinProject(props: { code: string } & JoinViewer) {
  const { code, user } = props
  const invitation = useQuery({ queryKey: joinKeys.invitation(code), queryFn: () => getInvitation(code) })
  const join = useMutation({ mutationFn: () => joinProject(code), onSuccess: () => { forgetJoin() } })

  const body = (() => {
    if (invitation.isPending) return <Loader2 className="mx-auto h-6 w-6 animate-spin text-slate-400" />
    if (invitation.isError) return <p role="alert" className="text-[13px] text-rose-300">{errorMessage(invitation.error)}</p>
    const invited = invitation.data
    const intro = (
      <div className="space-y-1">
        <p className="flex items-center justify-center gap-2 text-lg font-semibold text-slate-100">
          <Users size={18} className="text-[var(--leaf)]" /> {'appName' in invited ? `Open ${invited.appName}` : `Join ${invited.projectName}`}
        </p>
        <p className="text-[13px] text-slate-400">
          {'appName' in invited ? `${invited.inviterEmail} shared it with ${invited.email}.` : `${invited.inviterEmail} invited ${invited.email} to work on it with them.`}
        </p>
      </div>
    )
    const spentOnTheirAccount = invited.state === 'used' && user !== null && sameAddress(invited.email, user.email)
    if (invited.state !== 'open' && !spentOnTheirAccount) return <>{intro}<p role="alert" className="text-[13px] text-amber-200">{ENDED[invited.state]}</p></>
    const seen = <p className="text-xs text-slate-400">{`${invited.inviterEmail} will see when, and from which device and address, you sign in to their Koala. Each sign-in stays visible to them for a year, also after you leave.`}</p>
    if (join.data) return <>{intro}<Opened joined={join.data} /></>
    if (props.user === null) {
      const { onSignIn } = props
      return (
        <>
          {intro}
          {seen}
          <button type="button" className={button} onClick={() => { rememberJoin({ code, email: invited.email }); onSignIn() }}>Sign in or make your account</button>
        </>
      )
    }
    if (!sameAddress(invited.email, props.user.email)) {
      return (
        <>
          {intro}
          <p className="text-[13px] text-amber-200">This invite is for {invited.email}, and you are signed in as {props.user.email}.</p>
          <button type="button" className={button} onClick={props.onSignOut}>Sign out</button>
        </>
      )
    }
    return (
      <>
        {intro}
        {seen}
        <button type="button" className={button} disabled={join.isPending} onClick={() => join.mutate()}>{join.isPending ? 'Joining…' : 'appName' in invited ? 'Take it' : 'Join'}</button>
        {join.isError && <p role="alert" className="text-[13px] text-rose-300">{errorMessage(join.error)}</p>}
      </>
    )
  })()

  return (
    <div data-testid="join-project" className="flex min-h-screen items-center justify-center bg-[var(--bark-900)] p-6">
      <div className="w-full max-w-md space-y-3 rounded-2xl border border-[var(--bark-700)] bg-[var(--bark-800)] p-6 text-center">{body}</div>
    </div>
  )
}
