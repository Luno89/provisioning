import { useQuery } from '@tanstack/react-query'
import { getUnsentSecurityMail, securityMailKeys, type UnrecordedEvent, type UnsentMail } from '../api/security-mail'
import { unreadOf } from '../../../shared/lib/unread'
import ReadFailed from '../../../shared/components/ReadFailed'

const times = (attempts: number): string => (attempts === 1 ? 'once' : `${attempts} times`)

const unsentLine = (mail: UnsentMail): string =>
  `${mail.to} was not told "${mail.subject}": ${mail.why} (tried ${times(mail.attempts)}, ${mail.trying ? 'still trying' : 'refused, so not tried again'})`

const unrecordedLine = (event: UnrecordedEvent): string => [
  `${event.person}, "${event.subject}": ${event.why} (tried ${times(event.attempts)}, still trying).`,
  ...(event.alreadyMailed ? [] : ['They were not emailed about it yet.']),
  ...(event.lostOnRestart ? [`It could not be kept on root's disk either (${event.lostOnRestart}), so restarting root now would lose it.`] : []),
].join(' ')

function Untold({ title, about, lines }: { title: string; about: string; lines: Array<{ id: string; line: string }> }) {
  if (lines.length === 0) return null
  return (
    <section className="space-y-2" aria-label={title}>
      <h2 className="text-sm font-semibold text-amber-200">{title}</h2>
      <p className="text-xs text-slate-400">{about}</p>
      <ul className="space-y-1 text-xs text-slate-300">
        {lines.map(({ id, line }) => <li key={id}>{line}</li>)}
      </ul>
    </section>
  )
}

export function UnsentSecurityMail() {
  const untold = useQuery({ queryKey: securityMailKeys.unsent(), queryFn: getUnsentSecurityMail })
  const unread = unreadOf({ 'unsent security emails': untold })
  if (unread) return <ReadFailed unread={unread} />
  if (!untold.data) return null
  return (
    <>
      <Untold
        title="Security events not written down yet"
        about="These happened to someone's account and are not in the Security list of that account yet. Root keeps them and writes them down, with their email, as soon as it can."
        lines={untold.data.unrecorded.map((event) => ({ id: event.id, line: unrecordedLine(event) }))}
      />
      <Untold
        title="Security emails not sent"
        about="These people were not told by email about something that happened to their account. Each is still in the Security list of their own account."
        lines={untold.data.unsent.map((mail) => ({ id: mail.id, line: unsentLine(mail) }))}
      />
    </>
  )
}
