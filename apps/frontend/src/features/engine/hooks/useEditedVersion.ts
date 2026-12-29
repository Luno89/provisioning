import { useMemo, useState } from 'react'
import { canonicalJson } from '@koala/engine-core/canonical'
import type { MovedOn } from '../api/definition-versions'

export interface EditedVersion<T> {
  base: T
  dirty: boolean
  newest: T | undefined
  gone: boolean
  keepMine: () => void
  takeNewest: () => void
  savedAs: (saved: T) => void
  refused: (movedOn: MovedOn) => void
}

export function useEditedVersion<T extends { contentName?: string | undefined }>({ saved, draft, contentsOf, stampOf, onTake }: {
  saved: T
  draft: unknown
  contentsOf: (saved: T) => unknown
  stampOf: (saved: T) => string
  onTake: (saved: T, changed: boolean) => void
}): EditedVersion<T> {
  const [base, setBase] = useState(saved)
  const [seen, setSeen] = useState(saved)
  const [newest, setNewest] = useState<T>()
  const [gone, setGone] = useState(false)

  const written = useMemo(() => canonicalJson(draft), [draft])
  const says = (one: T): boolean => written === canonicalJson(contentsOf(one))
  const dirty = !says(base)

  const editFrom = (one: T): void => {
    setBase(one)
    setNewest(undefined)
    setGone(false)
  }

  const take = (one: T): void => {
    editFrom(one)
    onTake(one, !says(one))
  }

  if (stampOf(saved) !== stampOf(seen)) {
    setSeen(saved)
    if (stampOf(saved) === stampOf(base)) setNewest(undefined)
    else if (!dirty || says(saved)) take(saved)
    else setNewest(saved)
  }

  return {
    base,
    dirty,
    newest,
    gone,
    keepMine: () => editFrom(newest ?? { ...base, contentName: undefined }),
    takeNewest: () => { if (newest) take(newest) },
    savedAs: editFrom,
    refused: (movedOn) => setGone(movedOn.newest === undefined),
  }
}
