import { AlertTriangle, Check, Loader2 } from 'lucide-react'
import type { ModelStartup } from '../types/deployment'
import { downloadWords, loadWords, startupSteps } from '../lib/model-startup'

export function ModelStartupPanel({ startup }: { startup: ModelStartup }) {
  const steps = startupSteps(startup.phase)
  const download = startup.phase === 'downloading' ? startup.download : undefined
  const words = download ? downloadWords(download) : undefined
  const load = startup.phase === 'loading-weights' || startup.phase === 'warming-up' ? startup.load : undefined
  const loading = load ? loadWords(load) : undefined
  return (
    <section aria-label="How the model server starts" className="bg-slate-900/50 border border-slate-700/60 rounded-2xl p-6 flex flex-col gap-4">
      <ol className="flex flex-wrap gap-2">
        {steps.map((step) => (
          <li
            key={step.phase}
            aria-current={step.state === 'now' ? 'step' : undefined}
            className={`flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border ${step.state === 'now' ? 'border-blue-500/60 text-blue-300 bg-blue-950/40' : step.state === 'done' ? 'border-green-600/40 text-green-400' : 'border-slate-700 text-slate-500'}`}
          >
            {step.state === 'done' ? <Check size={12} aria-hidden /> : step.state === 'now' ? <Loader2 size={12} className="animate-spin" aria-hidden /> : null}
            {step.label}
          </li>
        ))}
      </ol>
      {download && words && (
        <div className="flex flex-col gap-2">
          <div className="h-2 rounded-full bg-slate-800 overflow-hidden" role="progressbar" aria-label="Model download" aria-valuemin={0} aria-valuemax={100} aria-valuenow={words.percent}>
            <div className={`h-full ${download.stalled ? 'bg-amber-500' : 'bg-blue-500'}`} style={{ width: `${words.percent}%` }} />
          </div>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-300 font-mono">
            <span>{words.amount}</span>
            <span>{words.rate}</span>
            {words.left && <span>{words.left}</span>}
            {download.file && <span className="text-slate-500 truncate">{download.file}</span>}
          </div>
          {download.stalled && (
            <p className="flex items-center gap-1.5 text-xs text-amber-300">
              <AlertTriangle size={12} aria-hidden /> The download has stalled: no bytes have come in a while. It goes on as soon as they do.
            </p>
          )}
        </div>
      )}
      {loading && (
        'percent' in loading ? (
          <div className="flex flex-col gap-2">
            <div className="h-2 rounded-full bg-slate-800 overflow-hidden" role="progressbar" aria-label="Model weight load" aria-valuemin={0} aria-valuemax={100} aria-valuenow={loading.percent}>
              <div className="h-full bg-blue-500" style={{ width: `${loading.percent}%` }} />
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-300 font-mono">
              <span>{loading.amount}</span>
              <span>{loading.percent}%</span>
            </div>
          </div>
        ) : (
          <p className="text-xs text-slate-300">{loading.note}</p>
        )
      )}
    </section>
  )
}
