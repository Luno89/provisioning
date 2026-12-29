import { useCallback, useEffect, useMemo, useRef } from 'react'

export interface Unsaved {
  dirty: boolean
  losesEdits: () => boolean
  nothingToLose: () => void
}

export function useUnsaved(dirty: boolean): Unsaved {
  const loses = useRef(dirty)
  useEffect(() => { loses.current = dirty }, [dirty])
  const losesEdits = useCallback(() => loses.current, [])
  const nothingToLose = useCallback(() => { loses.current = false }, [])
  return useMemo(() => ({ dirty, losesEdits, nothingToLose }), [dirty, losesEdits, nothingToLose])
}
