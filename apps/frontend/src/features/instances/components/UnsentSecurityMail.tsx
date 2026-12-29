import { useQuery } from '@tanstack/react-query'
import { getUnsentSecurityMail, securityMailKeys, type UnsentMail } from '../api/security-mail'
import { unreadOf } from '../../../shared/lib/unread'
import ReadFailed from '../../../shared/components/ReadFailed'

const tried = (mail: UnsentMail): string =>
  `tried ${mail.attempts === 1 ? 'once' : `${mail.attempts} times`}, ${mail.trying ? 'still trying' : 'refused, so not tried again'}`

export function UnsentSecurityMail() {
  const mails = useQuery({ queryKey: securityMailKeys.unsent(), queryFn: getUnsentSecurityMail })
  const unread = unreadOf({ 'unsent security emails': mails })
  if (unread) return <ReadFailed unread={unread} />
  if (!mails.data || mails.data.length === 0) return null
  return (
    <section className="space-y-2" aria-label="Security emails not sent">
      <h2 className="text-sm font-semibold text-amber-200">Security emails not sent</h2>
      <p className="text-xs text-slate-400">These people were not told by email about something that happened to their account. Each is still in the Security list of their own account.</p>
      <ul className="space-y-1 text-xs text-slate-300">
        {mails.data.map((mail) => <li key={mail.id}>{`${mail.to} was not told "${mail.subject}": ${mail.why} (${tried(mail)})`}</li>)}
      </ul>
    </section>
  )
}
