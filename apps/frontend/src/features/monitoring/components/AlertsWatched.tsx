import { Loader2 } from 'lucide-react'
import { unreadOf } from '../../../shared/lib/unread'
import ReadFailed from '../../../shared/components/ReadFailed'
import { useAlerts } from '../shared'
import { EpisodeList, RuleList, Section } from './Parts'

export function AlertsWatched() {
  const alerts = useAlerts()
  const alertsUnread = unreadOf({ alerts })
  const reading = alertsUnread ? null : <Loader2 size={12} className="animate-spin text-slate-500" />

  return (
    <>
      <Section title="Alerts set">
        {alertsUnread && <ReadFailed unread={alertsUnread} />}
        {alerts.data ? <RuleList rules={alerts.data.rules} /> : reading}
      </Section>
      <Section title="Alert history">
        {alerts.data ? <EpisodeList episodes={alerts.data.episodes} /> : reading}
      </Section>
    </>
  )
}
