import { Cloud, FileText, Network, Server, Shield } from 'lucide-react'
import { formatHash, useCan } from '../../platform'
import { Bar, Section, StateBadge } from '../../monitoring'
import { useShellContext } from '../hooks/shell-context'
import { Button } from '../../../shared/components/Button'
import { clusterCards, healthHash, useInfrastructure } from '../shared'
import { gpuLines } from '../../../shared/lib/gpu-lines'

export function ClustersSection() {
  const ctx = useShellContext()
  const view = useInfrastructure()
  const can = useCan()
  if (!ctx) return null
  const cards = clusterCards(ctx.clusters, view.data?.monitoring.clusters ?? [])

  return (
    <Section
      id="infrastructure-clusters"
      title={`Clusters · ${cards.length}`}
      right={(
        <div className="flex items-center gap-2">
          {can('administer') && (
            <a href={formatHash('host-koala')} className="flex items-center gap-1.5 rounded-md border border-[var(--bark-600)] px-3 py-1.5 text-[12px] text-slate-200 hover:bg-[var(--bark-700)]">
              <Server size={14} /> Host Koala on a server
            </a>
          )}
          <a href={formatHash('mesh')} className="flex items-center gap-1.5 rounded-md bg-blue-600 px-3 py-1.5 text-[12px] font-semibold text-white hover:bg-blue-500">
            <Network size={14} /> My Machines
          </a>
        </div>
      )}
    >
      <p className="text-[11px] text-slate-500">A cluster comes with a machine: add one under <a href={formatHash('mesh')} className="text-blue-300 hover:underline">My Machines</a>, and its cluster goes when the machine is removed there. Open one to see everything on it.</p>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {cards.map(({ cluster, health }) => (
          <div key={cluster.id} className={`space-y-2 rounded-md border p-3 ${health?.own ? 'border-purple-500/40 bg-purple-950/20' : 'border-[var(--bark-700)] bg-[var(--bark-900)]/40'}`} data-testid="cluster-card">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <a href={healthHash('cluster', cluster.id)} className="flex items-center gap-1.5 truncate text-[13px] font-semibold text-slate-100 hover:underline">
                  {health?.own ? <Shield size={13} className="shrink-0 text-purple-300" /> : <Cloud size={13} className="shrink-0 text-blue-300" />}
                  {cluster.name}
                </a>
                <div className="text-[10px] uppercase tracking-wide text-slate-500">{[cluster.machineId !== undefined ? 'machine' : undefined, health?.own ? 'this Koala runs here' : undefined].filter(Boolean).join(' · ')}</div>
              </div>
              {health ? <StateBadge state={health.state} /> : <span className="text-[11px] text-slate-400">{view.isPending ? 'being read' : cluster.status}</span>}
            </div>
            {health && health.reasons.length > 0 && <p className="text-[11px] text-slate-400">{health.reasons.join('; ')}</p>}
            {gpuLines(cluster).map((line) => <p key={line} className="text-[11px] text-slate-400">{line}</p>)}
            {view.isPending
              ? <p className="text-[11px] text-slate-500">Reading its measurements…</p>
              : !view.data ? null : (
                <>
                  <Bar label="CPU" share={health?.numbers.cpuShare} />
                  <Bar label="Memory" share={health?.numbers.memoryShare} />
                  <Bar label="Disk" share={health?.numbers.diskShare} />
                </>
              )}
            <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
              <span>{health ? `${health.apps} app${health.apps === 1 ? '' : 's'} · ${health.history.kept ?? health.history.days} days kept` : ''}</span>
              {!health?.own && (
                <span className="flex gap-1.5">
                  <Button small onClick={() => ctx.openDashboard('cluster', cluster.id)} label={`Logs of ${cluster.name}`}><FileText size={11} /> Logs</Button>
                </span>
              )}
            </div>
          </div>
        ))}
      </div>
    </Section>
  )
}

export default ClustersSection
