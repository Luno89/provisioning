import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Hand, Loader2, Square } from 'lucide-react'
import { cancelRunning, runningKeys, type RunningItem } from '../api/running'
import { errorMessage } from '../../../api/client'
import { ago } from '../../projects'
import { useRunning } from '../hooks/useRunning'
import { hashFor } from '../lib/opens'
import { formatHash } from '../../platform'
import ReadFailed from '../../../shared/components/ReadFailed'
import { Section } from '../../monitoring'
import { waitingText } from '../shared'

function Row({ item }: { item: RunningItem }) {
  const qc = useQueryClient()
  const [confirming, setConfirming] = useState(false)
  const cancel = useMutation({
    mutationFn: () => cancelRunning(item.workflowId),
    onSuccess: () => { setConfirming(false); void qc.invalidateQueries({ queryKey: runningKeys.view() }) },
  })
  const stoppable = item.cancel.via !== 'none'

  return (
    <li className="space-y-1 rounded-md border border-[var(--bark-700)] bg-[var(--bark-900)]/40 p-3" data-testid="running-item">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <a href={hashFor(item.opens)} className="text-[12px] font-semibold text-slate-100 hover:underline">{item.title}</a>
          <div className="text-[11px] text-slate-500">
            started {ago(item.since)}
            {item.asking?.length || item.waitsFor?.length ? <span className="ml-2 inline-flex items-center gap-1 text-amber-300"><Hand size={10} /> {waitingText(item)}</span> : null}
          </div>
        </div>
        {stoppable && !confirming && (
          <button type="button" onClick={() => setConfirming(true)} className="shrink-0 flex items-center gap-1 rounded border border-[var(--bark-600)] px-2 py-1 text-[11px] text-slate-300 hover:bg-[var(--bark-700)]">
            <Square size={10} /> Cancel
          </button>
        )}
      </div>
      {!stoppable && 'why' in item.cancel && <p className="text-[11px] text-slate-500">It cannot be cancelled: {item.cancel.why}.</p>}
      {confirming && (
        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <span className="text-slate-300">Cancel it? It ends what it is doing and stops; whatever it had not finished is left for later.</span>
          <button type="button" onClick={() => cancel.mutate()} disabled={cancel.isPending} className="rounded bg-rose-600 px-2 py-1 font-semibold text-white disabled:opacity-50">
            {cancel.isPending ? <Loader2 size={11} className="animate-spin" /> : 'Yes, cancel it'}
          </button>
          <button type="button" onClick={() => setConfirming(false)} className="rounded border border-slate-600 px-2 py-1 text-slate-300">Keep it running</button>
        </div>
      )}
      {cancel.isSuccess && <p className="text-[11px] text-slate-400">Cancelling — it runs its own ending, then goes from this list.</p>}
      {cancel.isError && <p className="text-[11px] text-rose-400">{errorMessage(cancel.error)}</p>}
    </li>
  )
}

export default function RunningSection() {
  const { data, unread } = useRunning({ enabled: true })

  return (
    <Section
      id="infrastructure-running"
      title={`Running${data?.items.length ? ` · ${data.items.length}` : ''}`}
      right={<a href={formatHash('temporal')} className="text-[11px] text-slate-400 hover:text-slate-200 hover:underline">All workflows</a>}
    >
      <div className="space-y-4">
        {unread && <ReadFailed unread={unread} />}
        {!data && !unread && <p className="text-[12px] text-slate-500">Reading what runs…</p>}
        {data && data.items.length === 0 && <p className="text-[12px] text-slate-500">Nothing is running.</p>}
        {data && data.items.length > 0 && <ul className="space-y-2">{data.items.map((item) => <Row key={item.workflowId} item={item} />)}</ul>}
        <p className="text-[11px] text-slate-500">The checks and memory keeping are paused and resumed on <a href={formatHash('agents')} className="text-slate-300 underline">Agents</a>, under Runs on its own.</p>
      </div>
    </Section>
  )
}
