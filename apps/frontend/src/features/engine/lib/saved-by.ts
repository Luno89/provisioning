import type { SavedBy, VersionView } from '../api/definition-versions'

export function savedByText(by: SavedBy): string {
  switch (by.kind) {
    case 'person':
      return 'You'
    case 'agent':
      return `Koala, as ${by.agent}`
    case 'operation':
      return `Publishing ${by.operation}, which moved it on`
    case 'kept':
      return 'As it stood before its versions were kept'
  }
}

export function whatItChanged(version: VersionView): readonly string[] {
  if (version.by.kind === 'kept') return []
  const said = version.changed.length > 0 ? version.changed : ['Saved with nothing changed']
  return version.restores === undefined ? said : [`Brought back version ${version.restores}`, ...said]
}

export const savedSince = (versions: readonly VersionView[], number: number): VersionView[] =>
  versions.filter((version) => version.number > number && version.by.kind !== 'kept')
