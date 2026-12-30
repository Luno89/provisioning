import { Plus } from 'lucide-react'
import type { Cluster } from '../../infrastructure'
import { ButtonLink } from '../../../shared/components/Button'
import { Card } from '../../../shared/components/Card'
import { PageHeader } from '../../../shared/components/PageHeader'
import ReadFailed from '../../../shared/components/ReadFailed'
import { Row, Rows } from '../../../shared/components/Rows'
import { State } from '../../../shared/components/State'
import { useMachines } from '../hooks/useMachines'
import { addMachineHash, machineHash, rentServerHash } from '../lib/machine-address'
import { onlineSaid, runningSaid, type MachineCard, type Measured } from '../lib/machine-cards'
import { MachineNow } from './MachineNow'

function MachineTile({ machine, measured }: { machine: MachineCard; measured: Measured }) {
  const { device } = machine
  const about = [machine.own ? 'This Koala runs here' : undefined, device?.os].filter(Boolean).join(' · ')
  const running = runningSaid(machine)
  return (
    <article data-testid="machine-card" className="flex flex-col gap-2 rounded-[10px] border border-[var(--bark-600)] bg-[var(--bark-800)] p-4">
      <div className="flex flex-wrap items-center gap-2">
        <a href={machineHash(machine.id)} className="min-w-0 flex-1 truncate text-sm font-semibold text-slate-100 hover:underline">{machine.name}</a>
        {device && <State tone={device.online ? 'good' : 'off'} testId="machine-online">{onlineSaid(device)}</State>}
      </div>
      {about && <div className="text-xs text-slate-400">{about}</div>}
      <MachineNow machine={machine} measured={measured} />
      {running && <div className="text-xs text-slate-400">{running}</div>}
      <div className="mt-auto flex justify-start pt-1">
        <ButtonLink small href={machineHash(machine.id)} label={`Open ${machine.name}`}>Open</ButtonLink>
      </div>
    </article>
  )
}

export function MachinesPage({ clusters }: { clusters: Cluster[] }) {
  const { cards, measured, unread, measuresUnread } = useMachines(clusters)
  return (
    <div className="mx-auto w-full max-w-[1100px]">
      <PageHeader
        title="Machines"
        about="Your computers. Apps, models and coding agents run on them; each dials out to Koala, so nothing needs opening on your router."
        action={<ButtonLink href={addMachineHash()} look="primary"><Plus size={14} /> Add a machine</ButtonLink>}
      />
      {unread && <ReadFailed unread={unread} className="mb-4" />}
      {measuresUnread && <ReadFailed unread={measuresUnread} className="mb-4" />}
      {!cards && !unread && <p role="status" className="text-sm text-slate-400">Reading your machines…</p>}
      {cards?.length === 0 && <p className="text-sm text-slate-400">You have no machines yet. Add this computer, or any other of yours.</p>}
      <div className="mb-6 grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-3">
        {(cards ?? []).map((machine) => <MachineTile key={machine.id} machine={machine} measured={measured} />)}
      </div>
      <Card title="More room">
        <Rows label="More room">
          <Row title="Rent a server" detail="Compare what a server costs at each provider. One you rent becomes a machine when you add it here, like any other computer.">
            <ButtonLink small href={rentServerHash()}>See prices</ButtonLink>
          </Row>
        </Rows>
      </Card>
    </div>
  )
}
