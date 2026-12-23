import { Loader2 } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { formatHash } from '../../platform'
import { Section } from '../../monitoring'
import { bytes } from '../shared'
import { listMachineModels, localAgentKeys, useLocalAgentDevices, useMachineModelsLive, type MachineModelsList } from '../../machines'
import { unreadOf } from '../../../shared/lib/unread'
import ReadFailed from '../../../shared/components/ReadFailed'

const ENGINE_OF_CACHE: Record<string, string> = {
  'vllm-model-cache': 'vLLM',
  'tabbyapi-model-cache': 'TabbyAPI',
  'radiance-model-cache': 'Radiance',
}

export function ClusterModels({ machineId }: { machineId: string }) {
  useMachineModelsLive()
  const devices = useLocalAgentDevices(true)
  const device = devices.data?.find((entry) => entry.id === machineId)
  const models = useQuery<MachineModelsList>({
    queryKey: localAgentKeys.models(machineId),
    queryFn: () => listMachineModels(machineId),
    enabled: device?.online === true,
  })
  const data = models.data
  const list = data?.models ?? []
  const unread = unreadOf({ [`downloaded models on ${device?.name ?? 'the machine'}`]: models })

  return (
    <Section
      title="Models on this machine"
      right={
        <span className="flex items-center gap-3">
          {data && list.length > 0 && <span className="text-[11px] font-mono text-slate-400">{bytes(data.totalBytes)} of weights</span>}
          <a href={formatHash('studio', ['models'])} className="text-[11px] text-blue-300 hover:underline">Run a model</a>
        </span>
      }
    >
      {device && !device.online && (
        <p className="text-[12px] text-slate-500" data-testid="cluster-models-offline">The machine&rsquo;s agent is offline — connect it to see the models it keeps.</p>
      )}
      {device?.online === true && models.isPending && (
        <p className="flex items-center gap-2 text-[12px] text-slate-400" data-testid="cluster-models-loading"><Loader2 size={13} className="animate-spin" /> Reading its model cache…</p>
      )}
      {device?.online === true && unread && <ReadFailed unread={unread} />}
      {device?.online === true && data && list.length === 0 && (
        <p className="text-[12px] text-slate-500" data-testid="cluster-models-empty">No downloaded models on this machine.</p>
      )}
      {device?.online === true && data && list.length > 0 && (
        <ul className="space-y-1 text-[12px]" data-testid="cluster-models-list">
          {list.map((model) => {
            const inUse = model.usedBy.length > 0
            return (
              <li key={`${model.cache}/${model.folder}`} className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                <span className="font-mono text-slate-200">{model.folder}</span>
                <span className="rounded border border-[var(--bark-700)] bg-[var(--bark-900)]/60 px-1.5 py-0.5 text-[10px] font-mono text-slate-400">{ENGINE_OF_CACHE[model.cache] ?? model.cache}</span>
                <span className="font-mono text-slate-300">{bytes(model.sizeBytes)}</span>
                {!model.complete && <span className="rounded border border-amber-500/20 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-mono text-amber-300">partial</span>}
                {inUse && <span className="text-[11px] text-slate-400">running in {model.usedBy.map((use) => use.name).join(', ')}</span>}
              </li>
            )
          })}
        </ul>
      )}
    </Section>
  )
}
