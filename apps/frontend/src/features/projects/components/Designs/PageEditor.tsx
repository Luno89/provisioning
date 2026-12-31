import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { Component, Editor } from 'grapesjs'
import 'grapesjs/dist/css/grapes.min.css'
import './page-editor.css'
import { Button } from '../../../../shared/components/Button'
import { openForEditing } from '../../lib/design-editing'
import { bodyOf, startPageEditor } from '../../lib/page-editor'
import { colourOf, movedBy, pixelsOf } from '../../lib/picked-block'

const COLOURS = [{ label: 'Text colour', style: 'color' }, { label: 'Background', style: 'background-color' }] as const
const SPACES = [{ label: 'Space inside it', style: 'padding', read: 'padding-top' }, { label: 'Space above and below it', style: 'margin-block', read: 'margin-top' }] as const

function Controls({ picked, editor }: { picked: Component; editor: Editor }) {
  const parent = picked.parent()!
  const at = picked.index()
  return (
    <div role="group" aria-label={`Selected: ${picked.getName()}`} className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <span className="font-semibold text-slate-100">Selected: {picked.getName()}</span>
      {COLOURS.map(({ label, style }) => {
        const colour = colourOf(picked, style)
        return (
          <label key={style} className="flex items-center gap-1.5">
            {label}
            <input type="color" value={colour ?? '#000000'} onChange={(event) => { picked.addStyle({ [style]: event.target.value }) }} className="h-6 w-8 cursor-pointer" />
            {colour === undefined && <span className="text-slate-400">none</span>}
          </label>
        )
      })}
      {SPACES.map(({ label, style, read }) => (
        <label key={style} className="flex items-center gap-1.5">
          {label}
          <input
            type="number"
            min={0}
            value={pixelsOf(picked, read) ?? ''}
            onChange={(event) => { if (event.target.value !== '') picked.addStyle({ [style]: `${event.target.value}px` }) }}
            className="w-16 rounded-md border border-[var(--bark-600)] bg-[var(--bark-900)] px-2 py-1 text-xs text-slate-100"
          />
          px
        </label>
      ))}
      <span className="flex gap-1">
        <Button small disabled={at === 0} onClick={() => { movedBy(picked, -1) }}>Move up</Button>
        <Button small disabled={at === parent.components().length - 1} onClick={() => { movedBy(picked, 1) }}>Move down</Button>
        <Button small disabled={!parent.get('selectable')} onClick={() => { editor.select(parent) }}>Select what holds it</Button>
      </span>
    </div>
  )
}

export default function PageEditor({ html, width, onChange }: { html: string; width: string; onChange: (html: string) => void }) {
  const [opened] = useState(html)
  const box = useRef<HTMLDivElement>(null)
  const [editor, setEditor] = useState<Editor>()
  const [picked, setPicked] = useState<Component>()
  const [, setChanges] = useState(0)
  const changed = useEffectEvent(onChange)
  useEffect(() => {
    const page = openForEditing(opened)
    const started = startPageEditor(page, { container: box.current! })
    started.onReady(() => {
      const start = bodyOf(started)
      setEditor(started)
      started.on('update', () => {
        const body = bodyOf(started)
        changed(body === start ? opened : page.saved(body))
        setChanges((count) => count + 1)
      })
    })
    started.on('component:selected component:deselected', () => { setPicked(started.getSelected()) })
    return () => { started.destroy() }
  }, [opened])

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2" data-testid="page-editor">
      <div className="flex min-h-8 shrink-0 flex-wrap items-center gap-3 text-xs text-slate-300">
        {editor && picked
          ? <Controls picked={picked} editor={editor} />
          : <p>Drag a block to move it, double-click text to change it, click anything to change its colours and spacing.</p>}
        <span className="ml-auto flex gap-1">
          <Button small disabled={!editor?.UndoManager.hasUndo()} onClick={() => { editor?.UndoManager.undo() }}>Undo</Button>
          <Button small disabled={!editor?.UndoManager.hasRedo()} onClick={() => { editor?.UndoManager.redo() }}>Redo</Button>
        </span>
      </div>
      <div className="flex min-h-0 flex-1 justify-center overflow-hidden rounded-lg border border-[var(--bark-700)] bg-[var(--bark-900)]">
        <div className="h-full max-w-full" style={{ width }}><div ref={box} className="page-editor" /></div>
      </div>
    </div>
  )
}
