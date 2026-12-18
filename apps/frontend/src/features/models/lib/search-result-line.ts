import type { ModelSearchResult } from '../api'

export function searchResultLine(model: ModelSearchResult): string {
  return [
    model.id,
    model.pipeline,
    model.downloads === undefined ? undefined : `${model.downloads.toLocaleString('en-US')} downloads`,
    model.lastModified ? `updated ${model.lastModified.slice(0, 10)}` : undefined,
  ].filter(Boolean).join(' · ')
}
