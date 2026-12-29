import type { Deployment } from '../../apps'
import type { Cluster } from '../../infrastructure'
import { PageHeader } from '../../../shared/components/PageHeader'
import ReadFailed from '../../../shared/components/ReadFailed'
import { useMachines } from '../hooks/useMachines'
import type { MachineTab } from '../lib/machine-address'
import { machineAt } from '../lib/machine-cards'
import { MachinePage } from './MachinePage'

export interface MachineAtProps {
  id: string
  tab: MachineTab
  clusters: Cluster[]
  deployments: Deployment[]
  onTab: (tab: MachineTab) => void
  onBack: () => void
}

export function MachineAt({ id, tab, clusters, deployments, onTab, onBack }: MachineAtProps) {
  const { cards, measured, unread, measuresUnread } = useMachines(clusters)
  if (!cards) return unread ? <ReadFailed unread={unread} /> : <p role="status" className="text-sm text-slate-400">Reading your machines…</p>
  const machine = machineAt(cards, id)
  if (!machine) {
    return (
      <div className="mx-auto w-full max-w-[1100px]">
        <PageHeader title="No machine here" about="There is no machine at this address. It was removed, or the address is not one Koala gave." back={{ label: 'Machines', onBack }} />
      </div>
    )
  }
  return (
    <div className="mx-auto w-full max-w-[1100px]">
      {unread && <ReadFailed unread={unread} className="mb-4" />}
      {measuresUnread && <ReadFailed unread={measuresUnread} className="mb-4" />}
      <MachinePage machine={machine} measured={measured} deployments={deployments} tab={tab} onTab={onTab} onBack={onBack} />
    </div>
  )
}
