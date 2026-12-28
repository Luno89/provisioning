import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { clusterKeys, listClusters } from '../../infrastructure'
import { listModels, providerKeys, setDefaultModel, type ModelProvider } from '../api'
import { formatContext, isLocal } from '../lib/model-groups'
import { deployedModelName } from '../lib/model-label'
import { useShellStore } from '../../platform'
import { Loader2 } from 'lucide-react'
import { localAgentKeys, listMachineModels, useLocalAgentDevices, useMachineModelsLive, type LocalAgentDevice } from '../../machines'
import { errorMessage } from '../../../api/client'
import { nothingRead, unreadOf } from '../../../shared/lib/unread'
import ReadFailed from '../../../shared/components/ReadFailed'

const quiet = 'rounded-md border border-[var(--bark-600)] px-2 py-0.5 text-[11px] text-slate-300 hover:bg-[var(--bark-700)] disabled:opacity-50'

export function OnYourMachines() {
  const qc = useQueryClient()
  const setView = useShellStore((s) => s.setView)
  const modelsRead = useQuery({ queryKey: providerKeys.list(), queryFn: listModels })
  const clustersRead = useQuery({ queryKey: clusterKeys.list(), queryFn: listClusters })
  const makeDefault = useMutation({
    mutationFn: (id: string) => setDefaultModel(id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['default-model'] }),
  })
  const unread = unreadOf({ models: modelsRead, clusters: clustersRead })
  const local = (modelsRead.data ?? []).filter(isLocal)
  const where = (m: ModelProvider) => {
    if (m.source === 'deployment') return clustersRead.data?.find((c) => c.id === m.clusterId)?.name ?? m.name
    return m.isMesh ? 'on your mesh' : m.baseUrl ?? 'endpoint'
  }
  return (
    <section className="space-y-2">
      <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">On your machines</h3>
      {unread && <ReadFailed unread={unread} />}
      {!nothingRead(unread) && local.length === 0 && <p className="text-[11px] text-slate-500">Nothing is running yet. Run a model above, or connect a machine on your mesh.</p>}
      <ul className="space-y-1">
        {local.map((m) => (
          <li key={m.id} className="flex flex-wrap items-center gap-2 rounded-md border border-[var(--bark-700)] px-2.5 py-1.5">
            <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-slate-200">{deployedModelName(m)}</span>
            <span className="text-[10px] text-slate-500">
              {[m.sourceLabel, where(m), formatContext(m.contextTokens)].filter(Boolean).join(' · ')}
            </span>
            {m.chatProblem && <span className="text-[10px] text-amber-400/90">{m.chatProblem}</span>}
            <button type="button" className={quiet} disabled={!!m.chatProblem || makeDefault.isPending} onClick={() => makeDefault.mutate(m.id)}>Make default</button>
            <button type="button" className={quiet} onClick={() => setView('infrastructure')}>Manage</button>
          </li>
        ))}
      </ul>
      {makeDefault.isError && <p className="text-[11px] text-rose-300" role="alert">{errorMessage(makeDefault.error)}</p>}
    </section>
  )
}

function MachineDownloads({ device: { id: deviceId, name, online } }: { device: Pick<LocalAgentDevice, 'id' | 'name' | 'online'> }) {
  const read = useQuery({ queryKey: localAgentKeys.models(deviceId), queryFn: () => listMachineModels(deviceId), enabled: online })
  const unread = unreadOf({ [`downloaded models on ${name}`]: read })
  const models = online ? read.data?.models ?? [] : []
  return (
    <div className="space-y-1">
      <p className="text-[11px] font-semibold text-slate-300">{name}{read.data && models.length > 0 && <span className="font-normal text-slate-500"> — {(read.data.totalBytes / 1e9).toFixed(1)} GB</span>}</p>
      {!online && <p className="text-[11px] text-slate-500">The machine&rsquo;s agent is offline — connect it to see the models it keeps.</p>}
      {online && read.isPending && <p className="flex items-center gap-2 text-[11px] text-slate-400"><Loader2 size={11} className="animate-spin" /> Reading its model cache…</p>}
      {online && unread && <ReadFailed unread={unread} />}
      {online && read.data && models.length === 0 && <p className="text-[11px] text-slate-500">No downloaded models on this machine.</p>}
      <ul className="space-y-1">
        {models.map((model) => (
          <li key={`${model.cache}/${model.folder}`} className="flex items-center gap-2 rounded-md border border-[var(--bark-700)] px-2.5 py-1">
            <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-slate-300">{model.folder}</span>
            <span className="text-[10px] text-slate-500">
              {[`${(model.sizeBytes / 1e9).toFixed(1)} GB`, ...(model.complete ? [] : ['partial']), ...(model.usedBy.length ? [`used by ${model.usedBy.map((u) => u.name).join(', ')}`] : [])].join(' · ')}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

export function DownloadedOnMachines() {
  useMachineModelsLive()
  const setView = useShellStore((s) => s.setView)
  const devices = useLocalAgentDevices()
  const unread = unreadOf({ machines: devices })
  const machines = devices.data ?? []
  if (!unread && machines.length === 0) return null
  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Downloaded on your machines</h3>
        <button type="button" className={quiet} onClick={() => setView('mesh')}>Remove in My Machines</button>
      </div>
      <p className="text-[11px] text-slate-500">Weights kept on each machine, ready to run again without downloading. A run using one keeps it.</p>
      {unread && <ReadFailed unread={unread} />}
      {machines.map((device) => <MachineDownloads key={device.id} device={device} />)}
    </section>
  )
}