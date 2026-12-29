import { describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useState } from 'react'
import { useEditedVersion } from './useEditedVersion'

interface Saved { text: string; version: string; contentName?: string | undefined }

const v = (version: string, text: string): Saved => ({ version, text, contentName: `name-of-${text}` })
const contentsOf = (saved: Saved) => ({ text: saved.text })
const stampOf = (saved: Saved) => `${saved.contentName}:${saved.version}`

const editing = (first: Saved) => {
  const taken = vi.fn()
  const hook = renderHook(({ saved }) => {
    const [text, setText] = useState(saved.text)
    const edited = useEditedVersion({ saved, draft: { text }, contentsOf, stampOf, onTake: (next, changed) => { taken(next.version, changed); setText(next.text) } })
    return { ...edited, text, setText }
  }, { initialProps: { saved: first } })
  return { ...hook, taken }
}

describe('what an editor is editing from', () => {
  it('is clean until the draft differs from the version it opened', () => {
    const { result } = editing(v('1', 'a'))
    expect(result.current.dirty).toBe(false)
    act(() => result.current.setText('b'))
    expect(result.current.dirty).toBe(true)
    expect(result.current.base.contentName).toBe('name-of-a')
  })

  it('takes a version saved elsewhere at once when nothing is unsaved', () => {
    const { result, rerender, taken } = editing(v('1', 'a'))
    rerender({ saved: v('2', 'b') })
    expect(result.current).toMatchObject({ text: 'b', dirty: false, base: { version: '2' }, newest: undefined })
    expect(taken.mock.calls).toEqual([['2', true]])
  })

  it('keeps unsaved edits when a version is saved elsewhere, and says which one is newest', () => {
    const { result, rerender } = editing(v('1', 'a'))
    act(() => result.current.setText('mine'))
    rerender({ saved: v('2', 'b') })
    expect(result.current).toMatchObject({ text: 'mine', dirty: true, base: { version: '1' }, newest: { version: '2' } })
  })

  it('edits on top of the newest when asked to keep the edits, and drops them when asked to take it', () => {
    const kept = editing(v('1', 'a'))
    act(() => kept.result.current.setText('mine'))
    kept.rerender({ saved: v('2', 'b') })
    act(() => kept.result.current.keepMine())
    expect(kept.result.current).toMatchObject({ text: 'mine', dirty: true, base: { version: '2' }, newest: undefined })

    const dropped = editing(v('1', 'a'))
    act(() => dropped.result.current.setText('mine'))
    dropped.rerender({ saved: v('2', 'b') })
    act(() => dropped.result.current.takeNewest())
    expect(dropped.result.current).toMatchObject({ text: 'b', dirty: false, base: { version: '2' }, newest: undefined })
  })

  it('takes a version whose contents are what the draft already says, without calling it a change', () => {
    const { result, rerender, taken } = editing(v('1', 'a'))
    act(() => result.current.setText('b'))
    rerender({ saved: v('2', 'b') })
    expect(result.current).toMatchObject({ dirty: false, newest: undefined, base: { version: '2' } })
    expect(taken.mock.calls).toEqual([['2', false]])
  })

  it('edits from what it just saved, though the list still shows the version before', () => {
    const { result, rerender } = editing(v('1', 'a'))
    act(() => result.current.setText('b'))
    act(() => result.current.savedAs(v('2', 'b')))
    expect(result.current).toMatchObject({ dirty: false, newest: undefined, base: { version: '2' } })
    act(() => result.current.setText('c'))
    rerender({ saved: v('2', 'b') })
    expect(result.current).toMatchObject({ text: 'c', newest: undefined, base: { version: '2' } })
  })

  it('says the copy is gone when a save was refused for that, and saves it as new once the edits are kept', () => {
    const { result } = editing(v('1', 'a'))
    act(() => result.current.setText('mine'))
    act(() => result.current.refused({ error: 'Your copy was deleted since you opened it. Nothing of yours was saved.', since: [] }))
    expect(result.current.gone).toBe(true)
    act(() => result.current.keepMine())
    expect(result.current).toMatchObject({ gone: false, dirty: true, text: 'mine' })
    expect(result.current.base.contentName).toBeUndefined()
  })
})
