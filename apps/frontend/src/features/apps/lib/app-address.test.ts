import { describe, expect, it } from 'vitest'
import { appHash, appTabOf, newAppHash } from './app-address'

describe('the address of adding an app', () => {
  it('is the catalogue, and under it the form of the app chosen', () => {
    expect(newAppHash()).toBe('#/apps/new')
    expect(newAppHash('immich')).toBe('#/apps/new/immich')
  })
})

describe('an app\'s address', () => {
  it('is the app\'s own, with its tab after it, and Overview needs no naming', () => {
    expect(appHash('books')).toBe('#/apps/books')
    expect(appHash('books', 'overview')).toBe('#/apps/books')
    expect(appHash('books', 'logs')).toBe('#/apps/books/logs')
  })

  it('keeps an id with a slash in it one part of the address', () => {
    expect(appHash('koala/books', 'settings')).toBe('#/apps/koala%2Fbooks/settings')
  })

  it('knows its five tabs by name, and no other', () => {
    expect(['overview', 'people', 'settings', 'logs', 'details'].map(appTabOf)).toEqual(['overview', 'people', 'settings', 'logs', 'details'])
    expect(appTabOf('modules')).toBeUndefined()
    expect(appTabOf(undefined)).toBeUndefined()
  })
})
