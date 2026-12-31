import { RefreshCw } from 'lucide-react'
import { unreadOf } from '../../../shared/lib/unread'
import ReadFailed from '../../../shared/components/ReadFailed'
import { useToolCallParsers, type ToolCallParserScope } from '../../models'
import type { ToolCalling } from '../lib/vllm-tool-calling'

export interface VllmToolCallingProps {
  idPrefix: string
  calling: ToolCalling
  enabled: boolean
  picked: string
  scope?: ToolCallParserScope | undefined
  onLookAgain?: (() => void) | undefined
  refreshing?: boolean | undefined
  canLookAgain?: boolean | undefined
  onChange: (next: { enabled: boolean; picked: string }) => void
}

export function VllmToolCalling({
  idPrefix, calling, enabled, picked, scope, onLookAgain, refreshing, canLookAgain, onChange,
}: VllmToolCallingProps) {
  const parsers = useToolCallParsers(scope)
  const choices = ('availableParsers' in calling && calling.availableParsers ? calling.availableParsers : undefined) ?? parsers.data ?? []
  const fromModel = 'fromModel' in calling ? calling.fromModel : undefined
  const parsersUnread = unreadOf({ 'tool call parsers': parsers })
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-3">
        <input type="checkbox" id={`${idPrefix}-tool-calling`} checked={enabled} onChange={(e) => onChange({ enabled: e.target.checked, picked })} className="w-4 h-4 rounded border-slate-600 bg-slate-800 text-blue-600 focus:ring-blue-500" />
        <label htmlFor={`${idPrefix}-tool-calling`} className="text-sm text-slate-300 cursor-pointer select-none">Serve tool calling</label>
        <span className="text-[10px] text-slate-500 ml-auto">Every Koala chat uses it</span>
      </div>
      {enabled ? (
        <div>
          <div className="flex items-center justify-between gap-2 mb-2">
            <label htmlFor={`${idPrefix}-tool-call-parser`} className="block text-[10px] font-black text-slate-500 uppercase tracking-widest">Tool Call Parser</label>
            {onLookAgain && canLookAgain && (
              <button
                type="button"
                onClick={onLookAgain}
                disabled={refreshing}
                className="inline-flex items-center gap-1 text-[10px] font-bold text-blue-400 hover:text-blue-300 disabled:opacity-50 transition-colors"
              >
                <RefreshCw size={11} className={refreshing ? 'animate-spin' : ''} />
                {refreshing ? 'Looking again...' : 'Look again'}
              </button>
            )}
          </div>
          <select id={`${idPrefix}-tool-call-parser`} value={picked} onChange={(e) => onChange({ enabled, picked: e.target.value })} className="w-full bg-slate-900 border border-slate-700 rounded-xl px-5 py-3 text-sm">
            <option value="">{fromModel ?? 'Pick the parser for this model'}</option>
            {choices.map((entry) => <option key={entry.parser} value={entry.parser}>{entry.parser} — {entry.label}</option>)}
          </select>
          {'parser' in calling && (
            <p className="text-[11px] text-slate-400 mt-2">
              Parser: {calling.parser} — {calling.sourceLabel}{!picked && calling.cached ? ' (cached)' : ''}
            </p>
          )}
          {parsersUnread && <ReadFailed unread={parsersUnread} className="mt-2" />}
          {'problem' in calling && <p role="alert" className="text-[11px] text-amber-400/90 mt-2">{calling.problem}</p>}
          {'waiting' in calling && <p className="text-[11px] text-slate-400 mt-2">{calling.waiting}</p>}
        </div>
      ) : (
        <p className="text-[11px] text-amber-400/90">Without tool calling, Koala&apos;s chats cannot run on this model.</p>
      )}
    </div>
  )
}
