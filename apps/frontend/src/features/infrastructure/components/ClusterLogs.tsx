import { useEffect, useId, useRef, useState } from 'react'
import { FileText, Gauge, Terminal, X } from 'lucide-react'
import { useInitialLogs } from '../../apps'
import { ClusterHealth } from '../../monitoring'
import { useLogSocket } from '../../platform'
import { AnsiText } from '../../../shared/components/AnsiText'
import ReadFailed from '../../../shared/components/ReadFailed'
import { followedLog } from '../../../shared/lib/followed-log'
import { nothingRead, unreadOf } from '../../../shared/lib/unread'

type Shown = 'log' | 'health'

const tabLook = (on: boolean): string =>
  `pb-2 px-1 text-sm font-bold transition-all flex items-center gap-1.5 ${on ? 'text-blue-500 border-b-2 border-blue-500' : 'text-slate-500 hover:text-slate-300'}`

export default function ClusterLogs({ clusterId, onClose }: { clusterId: string; onClose: () => void }) {
  const title = useId()
  const end = useRef<HTMLDivElement | null>(null)
  const [shown, setShown] = useState<Shown>('log')
  const [heard, setHeard] = useState('')
  const read = useInitialLogs({ type: 'cluster', id: clusterId }, shown === 'log')
  const unread = unreadOf({ 'provisioning logs': read })
  useLogSocket({ room: clusterId, onChunk: (chunk) => setHeard((before) => before + chunk), onReconnect: () => setHeard('') })
  useEffect(() => { end.current?.scrollIntoView({ behavior: 'smooth' }) }, [heard, read.data, shown])

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6 backdrop-blur-md">
      <div role="dialog" aria-modal="true" aria-labelledby={title} className="flex h-[85vh] w-full max-w-6xl flex-col rounded-2xl border border-slate-700 bg-slate-800 p-8 shadow-2xl">
        <div className="mb-6 flex items-start justify-between">
          <div className="flex-1 space-y-2">
            <h3 id={title} className="flex items-center gap-3 text-2xl font-bold"><FileText className="text-blue-500" aria-hidden />Execution Tracing</h3>
            <div className="flex gap-4 border-b border-slate-700">
              <button type="button" onClick={() => setShown('log')} className={tabLook(shown === 'log')}><Terminal size={14} aria-hidden /> Infrastructure</button>
              <button type="button" onClick={() => setShown('health')} className={tabLook(shown === 'health')}><Gauge size={14} aria-hidden /> Health</button>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close dashboard" className="text-slate-400 hover:text-white"><X size={24} /></button>
        </div>
        <div className="flex min-h-0 flex-1 gap-6">
          {shown === 'health' ? (
            <div className="min-h-0 flex-1 overflow-y-auto"><ClusterHealth clusterId={clusterId} /></div>
          ) : (
            <div className="relative flex-1 overflow-y-auto whitespace-pre-wrap rounded-xl border border-slate-700/50 bg-slate-950 p-6 font-mono text-[11px] leading-relaxed text-blue-100/90 shadow-inner">
              {unread && <ReadFailed unread={unread} />}
              {nothingRead(unread) ? null : <AnsiText text={followedLog(read.data?.content ?? '', heard) || 'Loading flow...'} />}
              <div ref={end} />
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
