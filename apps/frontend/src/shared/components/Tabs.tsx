import { useRef, type KeyboardEvent } from 'react'

export interface Tab<Id extends string> { id: Id; label: string }

const STEP: Record<string, (at: number, count: number) => number> = {
  ArrowRight: (at, count) => (at + 1) % count,
  ArrowLeft: (at, count) => (at - 1 + count) % count,
  Home: () => 0,
  End: (_at, count) => count - 1,
}

export function Tabs<Id extends string>({ label, tabs, current, onChoose }: { label: string; tabs: readonly Tab<Id>[]; current: Id; onChoose: (id: Id) => void }) {
  const buttons = useRef(new Map<Id, HTMLButtonElement>())
  const onKey = (event: KeyboardEvent) => {
    const step = STEP[event.key]
    if (!step) return
    const next = tabs[step(tabs.findIndex((tab) => tab.id === current), tabs.length)]
    if (!next) return
    event.preventDefault()
    onChoose(next.id)
    buttons.current.get(next.id)?.focus()
  }
  return (
    <div role="tablist" aria-label={label} className="mb-[18px] flex gap-1 overflow-x-auto border-b border-[var(--bark-600)]">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          ref={(button) => { if (button) buttons.current.set(tab.id, button); else buttons.current.delete(tab.id) }}
          type="button"
          role="tab"
          aria-selected={tab.id === current}
          tabIndex={tab.id === current ? 0 : -1}
          onClick={() => onChoose(tab.id)}
          onKeyDown={onKey}
          className={`cursor-pointer whitespace-nowrap border-b-2 px-3 py-2 text-sm ${tab.id === current ? 'border-[var(--leaf-light)] text-white' : 'border-transparent text-slate-400 hover:text-slate-200'}`}
        >
          {tab.label}
        </button>
      ))}
    </div>
  )
}
