import { Loader2, Zap } from 'lucide-react'
import { useGpuStatus } from '../api/clusters'
import { Section } from '../../monitoring'
import { nothingRead, unreadOf } from '../../../shared/lib/unread'
import ReadFailed from '../../../shared/components/ReadFailed'

export function GpuPanel({ clusterId }: { clusterId: string }) {
  const gpu = useGpuStatus(clusterId)
  if (gpu.isPending) return <Section title="GPUs"><Loader2 size={12} className="animate-spin text-slate-500" /></Section>
  const unread = unreadOf({ 'GPU status': gpu })
  if (nothingRead(unread)) return <Section title="GPUs"><ReadFailed unread={unread} /></Section>
  const status = gpu.data
  if (!status) return null
  const total = status.totalCapacity ?? 0
  const stale = unread && <ReadFailed unread={unread} />
  if (!total) return <Section title="GPUs">{stale}<p className="text-[11px] text-slate-500">No GPU on its nodes.</p></Section>

  return (
    <Section title="GPUs">
      {stale}
      <div className="space-y-2 rounded-md border border-[var(--bark-700)] bg-[var(--bark-900)]/40 p-3 text-[12px]" data-testid="gpu-panel">
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5 font-semibold text-slate-200"><Zap size={12} className="text-amber-400" /> {status.vendor !== 'none' ? `${status.vendor} GPUs` : 'GPUs'}</span>
          <span className={(status.availableGpus ?? 0) > 0 ? 'text-emerald-300' : 'text-rose-300'}>{status.availableGpus} of {status.totalAllocatable} free</span>
        </div>
        <div className="grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4">
          <div><div className="text-slate-500">Capacity</div><div className="text-slate-200">{status.totalCapacity}</div></div>
          <div><div className="text-slate-500">Allocatable</div><div className="text-slate-200">{status.totalAllocatable}</div></div>
          <div><div className="text-slate-500">In use</div><div className="text-amber-300">{status.totalAllocated}</div></div>
          <div><div className="text-slate-500">Free</div><div className="text-slate-200">{status.availableGpus}</div></div>
        </div>
        {(status.devicePlugins ?? []).map((plugin) => (
          <div key={plugin.name} className="flex justify-between text-[11px]">
            <span className="font-mono text-slate-300">{plugin.name}</span>
            <span className={plugin.status === 'active' ? 'text-emerald-300' : 'text-amber-300'}>{plugin.status === 'active' ? 'active' : 'degraded'}, {plugin.readyPods}/{plugin.desiredPods} ready</span>
          </div>
        ))}
        {(status.gpuPods ?? []).map((pod) => (
          <div key={`${pod.namespace}/${pod.name}`} className="flex justify-between text-[11px]">
            <span className="text-slate-300"><span className="text-amber-300">{pod.gpus} GPU</span> {pod.name} <span className="font-mono text-slate-500">({pod.namespace})</span></span>
            <span className={pod.status === 'Running' ? 'text-emerald-300' : 'text-amber-300'}>{pod.status}</span>
          </div>
        ))}
      </div>
    </Section>
  )
}

export default GpuPanel
