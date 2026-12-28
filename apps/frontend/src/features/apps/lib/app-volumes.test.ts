import { describe, it, expect } from 'vitest'
import { getVolumeDescription, sizesTyped } from './app-volumes'

describe('descriptions', () => {
  it('says what every known volume holds', () => {
    for (const v of ['db', 'web', 'library', 'metadata', 'config']) {
      expect(getVolumeDescription(v), v).toBeTruthy()
    }
  })

  it('says Immich\'s library holds its photos and videos, and its database its database', () => {
    expect(getVolumeDescription('library')).toBe('The photo and video library.')
    expect(getVolumeDescription('db')).toBe('Persistent storage for database engines (PostgreSQL, MariaDB, MySQL).')
  })

  it('says where a volume of an app deployed from its spec is mounted', () => {
    expect(getVolumeDescription('/audiobooks')).toBe('Mounted at /audiobooks')
  })
})

describe('the sizes a save sends', () => {
  it('are only those typed, never a box left empty', () => {
    expect(sizesTyped({ '/audiobooks': '50Gi', '/config': '', '/metadata': '  ' })).toEqual({ '/audiobooks': '50Gi' })
  })
})
