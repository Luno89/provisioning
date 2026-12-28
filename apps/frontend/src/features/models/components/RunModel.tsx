import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { deployApp, deployPayloadOf, deploymentKeys, EMPTY_WIZARD_DATA, listDeployments, openNewApp } from '../../apps'
import { clusterKeys, listClusters } from '../../infrastructure'
import { useShellStore } from '../../platform'
import { errorMessage } from '../../../api/client'
import { nothingRead, unreadOf } from '../../../shared/lib/unread'
import ReadFailed from '../../../shared/components/ReadFailed'
import { useLocalModelSearch, providerKeys, type LocalCandidate } from '../api'
import { appServing, engineLabel, freeRunName, localRunName, needsVariant, presetForCandidate, unsearchedReads, vendorsOf, type LocalGpuVendor } from '../lib/local-run'

const input = 'w-full rounded-md border border-[var(--bark-700)] bg-[var(--bark-900)] px-2.5 py-1.5 font-mono text-xs text-slate-200 outline-none focus:border-[var(--leaf-stem)]'
const primary = 'rounded-md bg-[var(--leaf-stem)] px-3 py-1.5 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-50'
const quiet = 'rounded-md border border-[var(--bark-600)] px-2.5 py-1 text-[11px] text-slate-300 hover:bg-[var(--bark-700)]'
const gib = (bytes: number): string => `${(bytes / 2 ** 30).toFixed(1)} GB`
const SERVING = ['deploying', 'running', 'unhealthy']

export function RunModel() {
  const qc = useQueryClient()
  const openAppDeploy = useShellStore((s) => s.openAppDeploy)
  const [clusterId, setClusterId] = useState('')
  const [vendor, setVendor] = useState<LocalGpuVendor | undefined>(undefined)
  const [query, setQuery] = useState('')

  const clustersRead = useQuery({ queryKey: clusterKeys.list(), queryFn: listClusters })
  const clustersUnread = unreadOf({ clusters: clustersRead })
  const clusters = useMemo(() => (clustersRead.data ?? []).filter((c) => vendorsOf(c).length > 0), [clustersRead.data])
  const cluster = clusters.find((c) => c.id === clusterId)
  const clusterVendors = cluster ? vendorsOf(cluster) : []
  const chosenVendor = vendor && clusterVendors.includes(vendor) ? vendor : clusterVendors[0]

  const search = useLocalModelSearch(chosenVendor, query, cluster?.machineId)
  const searchUnread = unreadOf({ 'model search': search })
  const candidates = search.data?.candidates ?? []
  const unnamed = search.data?.unnamed ?? []
  const retry = () => { void search.refetch() }
  const partsUnread = [
    ...(search.data?.machineUnread ? [{ what: `downloaded models on ${cluster?.name ?? 'the machine'}`, problem: search.data.machineUnread }] : []),
    ...unsearchedReads(search.data?.unsearched ?? []),
  ]
  const nothingMatches = search.data !== undefined && !search.isFetching && candidates.length === 0 && unnamed.length === 0 && partsUnread.length === 0

  const run = useMutation({
    mutationFn: async (candidate: LocalCandidate): Promise<string> => {
      if (!cluster || !chosenVendor) throw new Error('Pick a machine first')
      const apps = await listDeployments()
      const serving = needsVariant(candidate.engine) && !candidate.onMachine ? undefined : appServing(candidate, cluster.id, apps)
      if (serving && SERVING.includes(serving.status)) return `${serving.name} on ${cluster.name} already serves ${candidate.repo} (${serving.status}). Nothing was started.`
      const name = serving?.name ?? freeRunName(candidate.repo, apps.map((app) => app.name))
      const preset = presetForCandidate(candidate, cluster.id, chosenVendor, name)
      if (needsVariant(candidate.engine)) {
        openAppDeploy(preset)
        openNewApp(preset.appType)
        return `Koala picked ${engineLabel(candidate.engine)} for ${localRunName(candidate.repo)} — finish setting it up on the page that opened.`
      }
      const asked = await deployApp<{ state: 'running' | 'waiting'; message: string }>(deployPayloadOf({ ...EMPTY_WIZARD_DATA, ...preset } as never))
      return asked.state === 'waiting' ? `${name}: ${asked.message}` : `${name} is deploying on ${cluster.name}.`
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: deploymentKeys.list() })
      void qc.invalidateQueries({ queryKey: providerKeys.list() })
    },
  })

  return (
    <section className="space-y-3 rounded-md border border-[var(--bark-700)] bg-[var(--bark-900)]/40 p-4">
      <div>
        <h3 className="text-[13px] font-semibold text-slate-100">Run a model</h3>
        <p className="text-[11px] text-slate-400">Pick a machine and a model. Koala picks how to serve it for that machine&apos;s GPU — you only choose the variant when a format needs one.</p>
      </div>
      {clustersUnread && <ReadFailed unread={clustersUnread} />}
      {clusters.length === 0 && !nothingRead(clustersUnread) && (
        <p className="text-[11px] text-amber-300/90">No machine reports a GPU yet. Join a machine under My Machines; once its agent reports a GPU, it appears here.</p>
      )}
      {clusters.length > 0 && (
        <>
          <label className="block space-y-1">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Machine</span>
            <select className={input} value={clusterId} onChange={(e) => { setClusterId(e.target.value); setVendor(undefined); run.reset() }}>
              <option value="">Pick a machine…</option>
              {clusters.map((c) => <option key={c.id} value={c.id}>{c.name} — {vendorsOf(c).map((v) => v === 'nvidia' ? 'NVIDIA' : 'AMD').join(' + ')} GPU</option>)}
            </select>
          </label>
          {clusterVendors.length > 1 && (
            <div className="flex gap-1.5">
              {clusterVendors.map((v) => (
                <button key={v} type="button" className={chosenVendor === v ? primary : quiet} onClick={() => setVendor(v)}>
                  {v === 'nvidia' ? 'NVIDIA' : 'AMD'} GPU
                </button>
              ))}
            </div>
          )}
          {cluster && (
            <>
              <input className={input} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search models — qwen, llama, gemma…" aria-label="Search models to run" />
              {search.isFetching && <p className="flex items-center gap-2 text-[11px] text-slate-400"><Loader2 size={11} className="animate-spin" /> Searching…</p>}
              {searchUnread && <ReadFailed unread={searchUnread} />}
              {partsUnread.map(({ what, problem }) => <ReadFailed key={what} unread={{ what, error: new Error(problem), retry }} />)}
              {candidates.some((candidate) => candidate.onMachine) && (
                <p className="text-[11px] text-slate-500">A model already on this machine is not downloaded again. Koala still reads its size and settings from Hugging Face before it starts, so starting one needs the internet.</p>
              )}
              <ul className="max-h-64 space-y-1 overflow-y-auto">
                {candidates.map((candidate) => {
                  const variant = candidate.revision ?? candidate.file
                  return (
                    <li key={`${candidate.engine}:${candidate.repo}:${variant ?? ''}`}>
                      <button
                        type="button"
                        disabled={run.isPending}
                        onClick={() => run.mutate(candidate)}
                        className="flex w-full items-center justify-between gap-3 rounded-md border border-[var(--bark-700)] px-2.5 py-1.5 text-left hover:border-[var(--leaf-stem)] disabled:opacity-50"
                      >
                        <span className="min-w-0 truncate font-mono text-[12px] text-slate-200">{variant ? `${candidate.repo} ${variant}` : candidate.repo}</span>
                        <span className="shrink-0 text-[10px] text-slate-500">
                          {engineLabel(candidate.engine)}{candidate.onMachine
                            ? ` · on this machine${candidate.sizeBytes ? ` · ${gib(candidate.sizeBytes)}` : ''}`
                            : candidate.downloads ? ` · ${candidate.downloads.toLocaleString()} downloads` : ''}
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
              {unnamed.length > 0 && (
                <div className="space-y-1">
                  <p className="text-[11px] text-slate-500">Also on this machine, but Koala has no record of which model each of these is, so it cannot start them from here. Search for the model&apos;s full name: if one of these is that model, it shows as on this machine.</p>
                  <ul className="space-y-1">
                    {unnamed.map((weights) => (
                      <li key={`${weights.engine}:${weights.folder}`} className="flex items-center justify-between gap-3 rounded-md border border-dashed border-[var(--bark-700)] px-2.5 py-1.5">
                        <span className="min-w-0 truncate font-mono text-[12px] text-slate-400">{weights.folder}</span>
                        <span className="shrink-0 text-[10px] text-slate-500">{engineLabel(weights.engine)} · {gib(weights.sizeBytes)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {nothingMatches && (
                <p className="text-[11px] text-slate-500">Nothing matches. Try a different name — or type a full model ID and Koala will still find it.</p>
              )}
            </>
          )}
        </>
      )}
      {run.isSuccess && <p className="text-[11px] text-emerald-300" role="status">{run.data}</p>}
      {run.isError && <p className="text-[11px] text-rose-300" role="alert">{errorMessage(run.error)}</p>}
    </section>
  )
}
