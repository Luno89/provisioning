import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { clusterKeys, deployApp, deployPayloadOf, deploymentKeys, EMPTY_WIZARD_DATA, listClusters } from '../../infrastructure'
import { useShellStore } from '../../platform'
import { errorMessage } from '../../../api/client'
import { unreadOf } from '../../../shared/lib/unread'
import ReadFailed from '../../../shared/components/ReadFailed'
import { useLocalModelSearch, providerKeys, type LocalCandidate } from '../api'
import { engineLabel, localRunName, needsVariant, presetForCandidate, vendorsOf, type LocalGpuVendor } from '../lib/local-run'

const input = 'w-full rounded-md border border-[var(--bark-700)] bg-[var(--bark-900)] px-2.5 py-1.5 font-mono text-xs text-slate-200 outline-none focus:border-[var(--leaf-stem)]'
const primary = 'rounded-md bg-[var(--leaf-stem)] px-3 py-1.5 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-50'
const quiet = 'rounded-md border border-[var(--bark-600)] px-2.5 py-1 text-[11px] text-slate-300 hover:bg-[var(--bark-700)]'
const gib = (bytes: number): string => `${(bytes / 2 ** 30).toFixed(1)} GB`

export function RunModel() {
  const qc = useQueryClient()
  const openAppDeploy = useShellStore((s) => s.openAppDeploy)
  const [clusterId, setClusterId] = useState('')
  const [vendor, setVendor] = useState<LocalGpuVendor | undefined>(undefined)
  const [query, setQuery] = useState('')
  const [note, setNote] = useState<string | null>(null)

  const clustersRead = useQuery({ queryKey: clusterKeys.list(), queryFn: listClusters })
  const clustersUnread = unreadOf({ clusters: clustersRead })
  const clusters = useMemo(() => (clustersRead.data ?? []).filter((c) => vendorsOf(c).length > 0), [clustersRead.data])
  const cluster = clusters.find((c) => c.id === clusterId)
  const clusterVendors = cluster ? vendorsOf(cluster) : []
  const chosenVendor = vendor && clusterVendors.includes(vendor) ? vendor : clusterVendors[0]

  const search = useLocalModelSearch(chosenVendor, query, cluster?.id, !!cluster)
  const searchUnread = unreadOf({ 'model search': search })
  const candidates = search.data?.candidates ?? []
  const catalogueProblem = search.data && search.data.catalogue !== 'ok' ? search.data.catalogue : null
  // When the catalogue fails and the machine keeps nothing, the failure is the whole answer.
  const catalogueUnread = catalogueProblem && candidates.length === 0
    ? { what: 'model search', error: new Error(catalogueProblem), retry: () => { void search.refetch() } }
    : undefined

  const run = useMutation({
    mutationFn: (candidate: LocalCandidate) => {
      if (!cluster || !chosenVendor) throw new Error('Pick a machine first')
      const preset = presetForCandidate(candidate, cluster.id, chosenVendor)
      if (needsVariant(candidate.engine)) {
        openAppDeploy(preset)
        return Promise.resolve(undefined)
      }
      return deployApp(deployPayloadOf({ ...EMPTY_WIZARD_DATA, ...preset } as never))
    },
    onSuccess: (_data, candidate) => {
      void qc.invalidateQueries({ queryKey: deploymentKeys.list() })
      void qc.invalidateQueries({ queryKey: providerKeys.list() })
      setNote(needsVariant(candidate.engine)
        ? `Koala picked ${engineLabel(candidate.engine)} for ${localRunName(candidate.repo)} — finish picking its variant.`
        : `${localRunName(candidate.repo)} is deploying on ${cluster?.name ?? 'your machine'}.`)
    },
    onError: (err) => setNote(errorMessage(err)),
  })

  return (
    <section className="space-y-3 rounded-md border border-[var(--bark-700)] bg-[var(--bark-900)]/40 p-4">
      <div>
        <h3 className="text-[13px] font-semibold text-slate-100">Run a model</h3>
        <p className="text-[11px] text-slate-400">Pick a machine and a model. Koala picks how to serve it for that machine&apos;s GPU — you only choose the variant when a format needs one.</p>
      </div>
      {clustersUnread && <ReadFailed unread={clustersUnread} />}
      {clusters.length === 0 && !clustersUnread && (
        <p className="text-[11px] text-amber-300/90">No machine reports a GPU yet. Join a machine under My Machines; once its agent reports a GPU, it appears here.</p>
      )}
      {clusters.length > 0 && (
        <>
          <label className="block space-y-1">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Machine</span>
            <select className={input} value={clusterId} onChange={(e) => { setClusterId(e.target.value); setVendor(undefined) }}>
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
              <ul className="max-h-64 space-y-1 overflow-y-auto">
                {candidates.map((candidate) => (
                  <li key={`${candidate.engine}:${candidate.repo}`}>
                    <button
                      type="button"
                      disabled={run.isPending}
                      onClick={() => run.mutate(candidate)}
                      className="flex w-full items-center justify-between gap-3 rounded-md border border-[var(--bark-700)] px-2.5 py-1.5 text-left hover:border-[var(--leaf-stem)] disabled:opacity-50"
                    >
                      <span className="min-w-0 truncate font-mono text-[12px] text-slate-200">{candidate.repo}</span>
                      <span className="shrink-0 text-[10px] text-slate-500">
                        {engineLabel(candidate.engine)}{candidate.onMachine
                          ? ` · on this machine${candidate.sizeBytes ? ` · ${gib(candidate.sizeBytes)}` : ''}`
                          : candidate.downloads ? ` · ${candidate.downloads.toLocaleString()} downloads` : ''}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              {catalogueProblem && candidates.length > 0 && (
                <p className="text-[11px] text-amber-300/90" role="status">The model catalogue isn&apos;t answering, so this is all what is already on the machine.</p>
              )}
              {catalogueUnread && <ReadFailed unread={catalogueUnread} />}
              {candidates.length === 0 && !search.isFetching && !searchUnread && !catalogueUnread && (
                <p className="text-[11px] text-slate-500">Nothing matches. Try a different name — or type a full model ID and Koala will still find it.</p>
              )}
            </>
          )}
        </>
      )}
      {note && <p className="text-[11px] text-emerald-300" role="status">{note}</p>}
    </section>
  )
}