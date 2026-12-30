import type { Cluster } from '../../../infrastructure'
import { useCan } from '../../../platform'
import { AppPeople } from '../../../projects'
import { ButtonLink } from '../../../../shared/components/Button'
import { PageHeader } from '../../../../shared/components/PageHeader'
import ReadFailed from '../../../../shared/components/ReadFailed'
import { Tabs } from '../../../../shared/components/Tabs'
import { safeHref } from '../../../../shared/lib/safe-href'
import { unreadOf } from '../../../../shared/lib/unread'
import { useAppCatalogue } from '../../api/deployments'
import { APP_TABS, type AppTab } from '../../lib/app-address'
import { signsIn } from '../../lib/app-sign-in'
import { opensAt } from '../../lib/app-state'
import { appName } from '../../lib/catalogue'
import type { Deployment } from '../../types/deployment'
import { AppDetails } from './AppDetails'
import { AppLogs } from './AppLogs'
import { AppOverview } from './AppOverview'
import { AppSettings } from './AppSettings'
import { AppSignInReveal } from './AppSignInReveal'

export type { AppTab }

export interface AppPageProps {
  deployment: Deployment
  deployments: Deployment[]
  clusters: Cluster[]
  tab: AppTab
  onTab: (tab: AppTab) => void
  onBack: () => void
}

function People({ deployment }: { deployment: Deployment }) {
  const can = useCan()
  if (!can('manage-people')) return <p className="text-sm text-slate-400">Only someone who manages this Koala's people can share an app.</p>
  if (!deployment.isExposedPublicly && !deployment.isExposedLocally) {
    return <p className="text-sm text-slate-400">{deployment.name} has no address yet, so there is nothing to share. Give it one under Settings.</p>
  }
  return <AppPeople app={deployment.id} name={deployment.name} />
}

export default function AppPage({ deployment, deployments, clusters, tab, onTab, onBack }: AppPageProps) {
  const catalogueRead = useAppCatalogue()
  const catalogueUnread = unreadOf({ 'app catalogue': catalogueRead })
  const cluster = clusters.find((one) => one.id === deployment.clusterId)
  const opens = opensAt(deployment)
  return (
    <div className="mx-auto w-full max-w-[1100px]">
      <PageHeader
        title={deployment.name}
        about={`${appName(deployment.appType, catalogueRead.data ?? [])} · on ${cluster ? cluster.name : 'a machine that is gone'}`}
        back={{ label: 'Apps', onBack }}
        action={opens && <ButtonLink look="primary" href={safeHref(opens)} away>Open</ButtonLink>}
      />
      {signsIn(deployment.appType) && <div className="mb-3 flex flex-wrap items-start gap-2"><AppSignInReveal deploymentId={deployment.id} /></div>}
      {catalogueUnread && <ReadFailed unread={catalogueUnread} className="mb-3" />}
      <Tabs label={deployment.name} tabs={APP_TABS} current={tab} onChoose={onTab} />
      {tab === 'overview' && <AppOverview deployment={deployment} clusters={clusters} onTab={onTab} />}
      {tab === 'people' && <People deployment={deployment} />}
      {tab === 'settings' && <AppSettings deployment={deployment} deployments={deployments} clusters={clusters} onSaved={() => onTab('logs')} />}
      {tab === 'logs' && <AppLogs key={deployment.id} deploymentId={deployment.id} />}
      {tab === 'details' && <AppDetails deployment={deployment} />}
    </div>
  )
}
