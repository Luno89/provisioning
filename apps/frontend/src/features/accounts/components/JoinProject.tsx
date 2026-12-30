import { useMutation, useQuery } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { Button, ButtonLink } from '../../../shared/components/Button'
import { Card } from '../../../shared/components/Card'
import { Standalone } from '../../../shared/components/Standalone'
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

function Opened({ joined }: { joined: Joined }) {
  if ('projectId' in joined) return <ButtonLink look="primary" href={openProjectUrl(joined.projectId)}>Open {joined.projectName}</ButtonLink>
  if (joined.address) return <ButtonLink look="primary" href={joined.address}>Open {joined.appName}</ButtonLink>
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
    if (invitation.isPending) return <Loader2 className="h-6 w-6 animate-spin text-slate-400" />
    if (invitation.isError) return <p role="alert" className="text-[13px] text-rose-300">{errorMessage(invitation.error)}</p>
    const invited = invitation.data
    const spentOnTheirAccount = invited.state === 'used' && user !== null && sameAddress(invited.email, user.email)
    if (invited.state !== 'open' && !spentOnTheirAccount) return <p role="alert" className="text-[13px] text-amber-200">{ENDED[invited.state]}</p>
    const seen = <p className="text-xs text-slate-400">{`${invited.inviterEmail} will see when, and from which device and address, you sign in to their Koala. Each sign-in stays visible to them for a year, also after you leave.`}</p>
    if (join.data) return <Opened joined={join.data} />
    if (props.user === null) {
      const { onSignIn } = props
      return (
        <>
          {seen}
          <Button look="primary" onClick={() => { rememberJoin({ code, email: invited.email }); onSignIn() }}>Sign in or make your account</Button>
        </>
      )
    }
    if (!sameAddress(invited.email, props.user.email)) {
      return (
        <>
          <p className="text-[13px] text-amber-200">This invite is for {invited.email}, and you are signed in as {props.user.email}.</p>
          <Button onClick={props.onSignOut}>Sign out</Button>
        </>
      )
    }
    return (
      <>
        {seen}
        <Button look="primary" disabled={join.isPending} onClick={() => join.mutate()}>{join.isPending ? 'Joining…' : 'appName' in invited ? 'Take it' : 'Join'}</Button>
        {join.isError && <p role="alert" className="text-[13px] text-rose-300">{errorMessage(join.error)}</p>}
      </>
    )
  })()

  const invited = invitation.data
  const title = !invited ? 'An invite' : 'appName' in invited ? `Open ${invited.appName}` : `Join ${invited.projectName}`
  const about = !invited ? undefined : 'appName' in invited ? `${invited.inviterEmail} shared it with ${invited.email}.` : `${invited.inviterEmail} invited ${invited.email} to work on it with them.`

  return (
    <Standalone testId="join-project" title={title} about={about}>
      <Card><div className="flex flex-col items-start gap-3">{body}</div></Card>
    </Standalone>
  )
}
