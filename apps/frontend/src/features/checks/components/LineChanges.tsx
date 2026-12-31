import { useMemo } from 'react'
import { lineDiff } from '../lib/line-diff'

export default function LineChanges({ label, before, after }: { label: string; before: string; after: string }) {
  const lines = useMemo(() => lineDiff(before, after).filter((entry) => entry.kind !== 'same'), [before, after])
  return (
    <pre aria-label={label} className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded bg-[var(--bark-900)] p-2 text-[11px]">
      {lines.map((entry, index) => (
        <span key={index} className={`block ${entry.kind === 'added' ? 'text-emerald-300' : 'text-rose-300 line-through'}`}>{entry.kind === 'added' ? '+ ' : '− '}{entry.line}</span>
      ))}
    </pre>
  )
}
