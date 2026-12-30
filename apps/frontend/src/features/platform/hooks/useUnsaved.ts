import { useCallback, useEffect, useMemo, useRef } from 'react'

export interface Unsaved {
  dirty: boolean
  what: string
  losesEdits: () => boolean
  nothingToLose: () => void
}

const open = new Set<() => string | undefined>()

export const unsavedNow = (): string[] => [...open].flatMap((edits) => edits() ?? [])

const holding = (edits: () => string | undefined): (() => void) => {
  open.add(edits)
  return () => { open.delete(edits) }
}

export function useTypedText(what: string | undefined): void {
  useEffect(() => (what === undefined ? undefined : holding(() => what)), [what])
}

export function useUnsaved(dirty: boolean, what: string): Unsaved {
  const loses = useRef(dirty)
  useEffect(() => { loses.current = dirty }, [dirty])
  const losesEdits = useCallback(() => loses.current, [])
  const nothingToLose = useCallback(() => { loses.current = false }, [])

  useEffect(() => {
    if (!dirty) return undefined
    const letGo = holding(() => (loses.current ? what : undefined))
    const warn = (event: BeforeUnloadEvent) => { if (loses.current) event.preventDefault() }
    window.addEventListener('beforeunload', warn)
    return () => {
      letGo()
      window.removeEventListener('beforeunload', warn)
    }
  }, [dirty, what])

  return useMemo(() => ({ dirty, what, losesEdits, nothingToLose }), [dirty, what, losesEdits, nothingToLose])
}
