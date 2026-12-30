import { ShieldAlert, ShieldCheck } from 'lucide-react'
import { Bar, StateBadge } from '../../monitoring'
import { gpusSaid, type MachineCard, type Measured } from '../lib/machine-cards'
import MachineAgentUpdate from './MachineAgentUpdate'

function Load({ machine, measured }: { machine: MachineCard; measured: Measured }) {
  if (!machine.cluster) return <p className="text-xs text-slate-400">It has reported no cluster yet, so nothing on it is measured.</p>
  if (measured === 'reading') return <p className="text-xs text-slate-500">Reading its measurements…</p>
  if (measured === 'unread') return null
  const { health } = machine
  return (
    <div className="space-y-2">
      {health && (
        <div className="flex flex-wrap items-center gap-x-2 text-xs text-slate-400">
          <StateBadge state={health.state} />
          {health.reasons.length > 0 && <span>{health.reasons.join('; ')}</span>}
        </div>
      )}
      <Bar label="Processor" share={health?.numbers.cpuShare} />
      <Bar label="Memory" share={health?.numbers.memoryShare} />
      <Bar label="Disk" share={health?.numbers.diskShare} />
    </div>
  )
}

export function MachineNow({ machine, measured }: { machine: MachineCard; measured: Measured }) {
  const { device } = machine
  return (
    <div className="space-y-2" data-testid="machine-now">
      <Load machine={machine} measured={measured} />
      {gpusSaid(machine).map((line) => <p key={line} className="text-xs text-slate-400">{line}</p>)}
      {device?.agentsRefused && <p className="break-words text-xs text-red-300">Runs no coding agents and no commands for Koala: {device.agentsRefused}</p>}
      {device?.online && device.agentsConfined && (
        <span
          className="inline-flex items-center gap-1 rounded border border-emerald-500/20 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] text-emerald-400"
          title="Coding agents and Koala's commands on this machine run inside bubblewrap: each writes only its own workspace, an agent's own sign-in folder and your build caches, reads the rest of your home but the places hidden under Coding agents, and never reaches the machine's cluster"
        >
          <ShieldCheck size={10} /> in bubblewrap
        </span>
      )}
      {device?.online && !device.agentsConfined && !device.agentsRefused && (
        <span
          className="inline-flex items-center gap-1 rounded border border-amber-500/20 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[10px] text-amber-400"
          title="This machine's agent has not said it runs coding agents and commands inside bubblewrap, so they run directly on the host, with no isolation"
        >
          <ShieldAlert size={10} /> raw access
        </span>
      )}
      {device && <MachineAgentUpdate device={device} />}
      {!device && <p className="text-xs text-amber-300">Its machine is not among your machines.</p>}
    </div>
  )
}
