import { useState } from 'react'
import { definitionText, whatChanged } from '@koala/agent-engine/procedure'
import type { DefinitionKind } from '../../api/definition-versions'
import { savedByText, savedSince, whatItChanged } from '../../lib/saved-by'
import { useVersions } from './shared'
import { LineChanges } from '../../../checks'
import { unreadOf } from '../../../../shared/lib/unread'
import ReadFailed from '../../../../shared/components/ReadFailed'

export interface EditedContents {
  version: string
  contents: Record<string, unknown>
}

const button = 'rounded-md border border-amber-500/40 px-2 py-0.5 text-[11px] text-amber-100 hover:bg-amber-500/15'

export default function SavedElsewhere({ kind, id, base, newest, draft, onKeep, onTake }: {
  kind: DefinitionKind
  id: string
  base: EditedContents
  newest: EditedContents | undefined
  draft: Record<string, unknown>
  onKeep: () => void
  onTake: () => void
}) {
  const [looking, setLooking] = useState(false)
  if (!newest) {
    return (
      <section aria-label="Saved elsewhere" className="flex flex-wrap items-center gap-2 border-b border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-100">
        <p>Your copy was deleted while you were editing it. Keep your edits, and saving makes it again; its earlier versions are still kept.</p>
        <button type="button" className={button} onClick={onKeep}>Keep my edits</button>
      </section>
    )
  }
  return (
    <section aria-label="Saved elsewhere" className="max-h-96 shrink-0 space-y-2 overflow-auto border-b border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-100">
      <p>Version {newest.version} was saved while you were editing version {base.version}. Your edits are still here and not saved.</p>
      <Since kind={kind} id={id} number={Number(base.version)} />
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} onClick={() => setLooking(!looking)}>{looking ? 'Hide what changed' : 'See what changed'}</button>
        <button type="button" className={button} onClick={onKeep}>Keep my edits, on top of version {newest.version}</button>
        <button type="button" className={button} onClick={onTake}>Drop my edits and open version {newest.version}</button>
      </div>
      {looking && (
        <div className="grid gap-3 md:grid-cols-2">
          <Changes kind={kind} title={`From version ${base.version} to version ${newest.version}`} label="What changed since the version you edited" before={base.contents} after={newest.contents} />
          <Changes kind={kind} title={`What saving your edits would change in version ${newest.version}`} label="What saving your edits would change" before={newest.contents} after={draft} />
        </div>
      )}
    </section>
  )
}

function Since({ kind, id, number }: { kind: DefinitionKind; id: string; number: number }) {
  const read = useVersions(kind, id)
  const unread = unreadOf({ versions: read })
  return (
    <>
      {unread && <ReadFailed unread={unread} />}
      <ul className="list-disc pl-4 empty:hidden">
        {savedSince(read.data ?? [], number).map((version) => (
          <li key={version.number}>Version {version.number} · {savedByText(version.by)} · {new Date(version.at).toLocaleString()}: {whatItChanged(version).join('; ')}</li>
        ))}
      </ul>
    </>
  )
}

function Changes({ kind, title, label, before, after }: { kind: DefinitionKind; title: string; label: string; before: Record<string, unknown>; after: Record<string, unknown> }) {
  return (
    <div className="min-w-0">
      <h3 className="font-semibold">{title}</h3>
      <ul className="list-disc pl-4">{whatChanged(kind, before, after).map((said) => <li key={said}>{said}</li>)}</ul>
      <LineChanges label={label} before={definitionText(kind, before)} after={definitionText(kind, after)} />
    </div>
  )
}
