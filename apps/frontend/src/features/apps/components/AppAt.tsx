import type { Cluster } from '../../infrastructure'
import { PageHeader } from '../../../shared/components/PageHeader'
import type { AppTab } from '../lib/app-address'
import type { Deployment } from '../types/deployment'
import AppPage from './AppPage/index'

export interface AppAtProps {
  id: string
  tab: AppTab
  deployments: Deployment[]
  read: boolean
  clusters: Cluster[]
  onTab: (tab: AppTab) => void
  onBack: () => void
}

export function AppAt({ id, tab, deployments, read, clusters, onTab, onBack }: AppAtProps) {
  const deployment = deployments.find((one) => one.id === id)
  if (deployment) return <AppPage deployment={deployment} deployments={deployments} clusters={clusters} tab={tab} onTab={onTab} onBack={onBack} />
  if (!read) return <p role="status" className="text-sm text-slate-400">Reading your apps…</p>
  return (
    <div className="mx-auto w-full max-w-[1100px]">
      <PageHeader title="No app here" about="There is no app at this address. It was removed, or the address is not one Koala gave." back={{ label: 'Apps', onBack }} />
    </div>
  )
}
