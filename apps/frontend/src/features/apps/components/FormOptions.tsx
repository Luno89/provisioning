import { useId } from 'react'
import ReadFailed from '../../../shared/components/ReadFailed'
import type { Unread } from '../../../shared/lib/unread'

export function DtypeOptions() {
  return (
    <>
      <option value="">Auto (model default)</option>
      <option value="half">half / float16</option>
      <option value="bfloat16">bfloat16</option>
      <option value="float32">float32</option>
    </>
  )
}

export function SearchEngineOptions() {
  return (
    <>
      <option value="duckduckgo">DuckDuckGo — no API key needed</option>
      <option value="tavily">Tavily</option>
      <option value="brave">Brave Search</option>
      <option value="serper">Serper</option>
      <option value="bing">Bing</option>
    </>
  )
}

export interface TabbyTagOption { tag: string; label: string; cached?: boolean | undefined }

export function TabbyTagOptions({ options, chosen, loading }: { options: readonly TabbyTagOption[]; chosen: string; loading: boolean }) {
  return (
    <>
      {!options.some((opt) => opt.tag === chosen) && <option value={chosen}>{loading ? 'Checking available images...' : chosen}</option>}
      {options.map((opt) => (
        <option key={opt.tag} value={opt.tag}>{opt.label}{opt.cached ? ' ✓ cached locally' : ''}</option>
      ))}
    </>
  )
}

export function TabbyTagNotes({ loading, stale, cachedUnread }: { loading: boolean; stale: Unread | undefined; cachedUnread: Unread | undefined }) {
  return (
    <>
      {loading && <p className="text-[11px] text-slate-500 mt-1">Fetching available tags from ghcr.io...</p>}
      {stale && <ReadFailed unread={stale} className="mt-1" />}
      {cachedUnread && <ReadFailed unread={cachedUnread} className="mt-1" />}
    </>
  )
}

export function HfTokenField({ value, onChange }: { value: string; onChange: (token: string) => void }) {
  const id = useId()
  return (
    <div>
      <label htmlFor={id} className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">HuggingFace Token</label>
      <input id={id} type="password" value={value} onChange={(e) => onChange(e.target.value)} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 font-mono focus:border-blue-500 focus:outline-none transition-all" placeholder="Leave blank to keep current token" />
    </div>
  )
}
