import { Loader2 } from 'lucide-react'
import { errorMessage } from '../../../api/client'
import type { AutoModeState } from '../hooks/useAutoMode'
import ReadFailed from '../../../shared/components/ReadFailed'
import { nothingRead } from '../../../shared/lib/unread'

export default function AutoModeSwitch({ state, label, explain }: { state: AutoModeState; label: string; explain: string }) {
  const failed = state.unread && <ReadFailed unread={state.unread} />
  if (nothingRead(state.unread)) return failed
  return (
    <div className="flex flex-col gap-1" data-testid="auto-mode">
      {failed}
      <label className="flex items-center gap-2 text-[12px] text-slate-300 cursor-pointer">
        <input
          type="checkbox"
          aria-label={label}
          checked={state.on === true}
          disabled={state.on === undefined || state.switching}
          onChange={(event) => state.turn(event.target.checked)}
          className="accent-amber-400"
        />
        {label}
        {state.switching && <Loader2 size={11} className="animate-spin text-slate-400" />}
      </label>
      <span className="text-[11px] text-slate-500">{explain}</span>
      {state.error ? <span role="alert" className="text-[11px] text-rose-300">{errorMessage(state.error)}</span> : null}
    </div>
  )
}
