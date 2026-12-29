import { useState } from 'react'
import { History } from 'lucide-react'
import type { DefinitionKind, DeletedDefinition } from '../../api/definition-versions'
import DefinitionHistory from './DefinitionHistory'

export default function DeletedDefinitions({ kind, deleted }: { kind: DefinitionKind; deleted: readonly DeletedDefinition[] }) {
  const [open, setOpen] = useState<string>()
  if (deleted.length === 0) return null
  return (
    <section className="space-y-2">
      <h2 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-400"><History size={13} /> Deleted, versions kept</h2>
      <p className="text-xs">Restoring one brings the {kind} back as its next version.</p>
      {deleted.map((one) => (
        <div key={one.id} className="space-y-2 rounded-md border border-[var(--bark-700)] p-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-mono text-slate-200">{one.id}</span>
            <span className="text-slate-500">last saved as version {one.last}, {new Date(one.at).toLocaleString()}</span>
            <button type="button" aria-label={`${open === one.id ? 'Hide' : 'Show'} the versions of ${one.id}`} onClick={() => setOpen(open === one.id ? undefined : one.id)} className="ml-auto rounded-md border border-[var(--bark-600)] px-2 py-0.5 text-[11px] text-slate-300 hover:bg-[var(--bark-700)]">{open === one.id ? 'Hide' : 'Versions'}</button>
          </div>
          {open === one.id && <DefinitionHistory kind={kind} id={one.id} current={undefined} />}
        </div>
      ))}
    </section>
  )
}
