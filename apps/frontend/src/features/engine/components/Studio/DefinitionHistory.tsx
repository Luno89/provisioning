import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { definitionText } from '@koala/agent-engine/procedure'
import type { DefinitionKind, VersionView } from '../../api/definition-versions'
import { savedByText, whatItChanged } from '../../lib/saved-by'
import { errorMessage, useComparison, useOpenedVersion, useRestoreVersion, useVersions } from './shared'
import { LineChanges } from '../../../checks'
import { unreadOf } from '../../../../shared/lib/unread'
import ReadFailed from '../../../../shared/components/ReadFailed'

type Showing = { what: 'whole'; which: string } | { what: 'difference'; before: string; after: string }

const button = 'rounded-md border border-[var(--bark-600)] px-2 py-0.5 text-[11px] text-slate-300 hover:bg-[var(--bark-700)] disabled:cursor-not-allowed disabled:opacity-40'
const field = 'rounded-md border border-[var(--bark-700)] bg-[var(--bark-900)] px-2 py-1 text-xs text-slate-200 outline-none focus:border-[var(--leaf-stem)]'

const numberOf = (versions: readonly VersionView[], which: string): string => {
  const version = versions.find((one) => one.name === which)
  return version ? String(version.number) : which
}

export default function DefinitionHistory({ kind, id, current, open, blockedBecause }: {
  kind: DefinitionKind
  id: string
  current: string | undefined
  open?: string | undefined
  blockedBecause?: string | undefined
}) {
  const read = useVersions(kind, id)
  const restore = useRestoreVersion(kind, id)
  const [showing, setShowing] = useState<Showing | undefined>(open === undefined ? undefined : { what: 'whole', which: open })
  const [picked, setPicked] = useState<{ before?: string; after?: string }>({})
  const versions = read.data ?? []
  const unread = unreadOf({ versions: read })
  const inUse = versions.find((version) => version.name === current)?.number
  const before = picked.before ?? String(versions[1]?.number ?? '')
  const after = picked.after ?? String(versions[0]?.number ?? '')

  return (
    <section aria-label="History" className="space-y-3 text-xs text-slate-300">
      {unread && <ReadFailed unread={unread} />}
      {read.isPending && <p className="flex items-center gap-1 text-slate-500"><Loader2 size={12} className="animate-spin" /> Reading its versions…</p>}
      {read.data?.length === 0 && <p className="text-slate-400">Nothing was saved yet: this is the {kind} as Koala ships it. Once you save a copy, every version of it is kept here.</p>}

      {restore.isSuccess && <p role="status" className="text-emerald-300">Version {restore.variables.version} is back, saved as version {restore.data}.</p>}
      {restore.isError && <p role="alert" className="whitespace-pre-wrap text-red-300">Not restored: {errorMessage(restore.error)}</p>}

      {versions.length > 1 && (
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5">Compare
            <select className={field} value={before} onChange={(event) => setPicked({ ...picked, before: event.target.value })}>
              {versions.map(({ number }) => <option key={number} value={number}>version {number}</option>)}
            </select>
          </label>
          <label className="flex items-center gap-1.5">with
            <select className={field} value={after} onChange={(event) => setPicked({ ...picked, after: event.target.value })}>
              {versions.map(({ number }) => <option key={number} value={number}>version {number}</option>)}
            </select>
          </label>
          <button type="button" className={button} onClick={() => setShowing({ what: 'difference', before, after })}>Show the difference</button>
        </div>
      )}

      {showing && !read.isPending && (
        <div className="rounded-md border border-[var(--bark-700)] p-3">
          {showing.what === 'whole'
            ? <Whole kind={kind} id={id} which={showing.which} />
            : <Difference kind={kind} id={id} before={showing.before} after={showing.after} />}
          <button type="button" className={`${button} mt-2`} onClick={() => setShowing(undefined)}>Close</button>
        </div>
      )}

      <ol className="divide-y divide-[var(--bark-800)] rounded-md border border-[var(--bark-700)] empty:hidden">
        {versions.map((version) => (
          <li key={version.number} className="space-y-1 px-3 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-slate-100">Version {version.number}</span>
              {version.number === inUse && <span className="rounded bg-emerald-500/15 px-1.5 text-[10px] text-emerald-300">in use now</span>}
              <span className="text-slate-400">{savedByText(version.by)}</span>
              <time dateTime={version.at} className="text-slate-500">{new Date(version.at).toLocaleString()}</time>
              <span className="ml-auto flex gap-1.5">
                {version.from !== undefined && (
                  <button type="button" className={button} aria-label={`What changed in version ${version.number}`} onClick={() => setShowing({ what: 'difference', before: numberOf(versions.filter((one) => one.number < version.number), version.from!), after: String(version.number) })}>What changed</button>
                )}
                <button type="button" className={button} aria-label={`Open version ${version.number}`} onClick={() => setShowing({ what: 'whole', which: String(version.number) })}>Open</button>
                {version.name !== current && (
                  <button type="button" className={button} aria-label={`Restore version ${version.number}`} disabled={restore.isPending || blockedBecause !== undefined} title={blockedBecause ?? `Saves version ${version.number} again as a new version; nothing is taken out of the history`} onClick={() => restore.mutate({ version: String(version.number), from: current })}>Restore</button>
                )}
              </span>
            </div>
            <ul className="list-disc pl-4 text-slate-400 empty:hidden">
              {whatItChanged(version).map((said) => <li key={said}>{said}</li>)}
            </ul>
          </li>
        ))}
      </ol>
    </section>
  )
}

function Whole({ kind, id, which }: { kind: DefinitionKind; id: string; which: string }) {
  const read = useOpenedVersion(kind, id, which)
  const unread = unreadOf({ 'that version': read })
  if (unread) return <ReadFailed unread={unread} />
  if (!read.data) return <p className="text-slate-500">Opening it…</p>
  const title = read.data.version ? `Version ${read.data.version.number}` : 'What the run used, never saved under a number'
  return (
    <>
      <h3 className="font-semibold text-slate-100">{title}</h3>
      <pre aria-label={`${title}, whole`} className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap rounded bg-[var(--bark-900)] p-2 text-[11px]">{definitionText(kind, read.data.contents)}</pre>
    </>
  )
}

function Difference({ kind, id, before, after }: { kind: DefinitionKind; id: string; before: string; after: string }) {
  const read = useComparison(kind, id, before, after)
  const unread = unreadOf({ 'those two versions': read })
  if (unread) return <ReadFailed unread={unread} />
  if (!read.data) return <p className="text-slate-500">Comparing them…</p>
  const named = (number: number | undefined): string => (number === undefined ? `the ${kind} it was copied from` : `version ${number}`)
  return (
    <>
      <h3 className="font-semibold text-slate-100">From {named(read.data.before.number)} to {named(read.data.after.number)}</h3>
      {read.data.changed.length === 0
        ? <p className="text-slate-400">They are the same.</p>
        : (
          <>
            <ul className="list-disc pl-4">{read.data.changed.map((said) => <li key={said}>{said}</li>)}</ul>
            <LineChanges label="What is different, line by line" before={read.data.before.text} after={read.data.after.text} />
          </>
        )}
    </>
  )
}
