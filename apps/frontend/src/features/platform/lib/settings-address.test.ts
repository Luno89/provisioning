import { describe, expect, it } from 'vitest'
import { SETTINGS_SECTIONS, settingsHash, settingsSectionOf, settingsSectionsFor } from './settings-address'

const can = (...allowed: string[]) => (action: string) => allowed.includes(action)

describe('the sections of Settings', () => {
  it('are You, This Koala, People, Connections, Alerts, and Files and backups, in that order', () => {
    expect(SETTINGS_SECTIONS.map((section) => [section.id, section.label])).toEqual([
      ['you', 'You'], ['koala', 'This Koala'], ['people', 'People'], ['connections', 'Connections'], ['alerts', 'Alerts'], ['files', 'Files and backups'],
    ])
  })

  it('each have an address of their own, and You is where Settings opens', () => {
    expect(settingsHash()).toBe('#/settings')
    expect(settingsHash('you')).toBe('#/settings')
    expect(settingsHash('connections')).toBe('#/settings/connections')
    expect(settingsHash('files')).toBe('#/settings/files')
  })

  it('are named by their address, and an address that names none is no section', () => {
    expect(settingsSectionOf(undefined)).toBe('you')
    expect(settingsSectionOf('koala')).toBe('koala')
    expect(settingsSectionOf('accounts')).toBeUndefined()
  })

  it('show someone who only works on projects what is theirs: themselves, how they are told, and their files', () => {
    expect(settingsSectionsFor(can()).map((section) => section.id)).toEqual(['you', 'alerts', 'files'])
  })

  it('show whoever uses this Koala the Koala itself and its connections, and People only to who may let people in', () => {
    expect(settingsSectionsFor(can('use')).map((section) => section.id)).toEqual(['you', 'koala', 'connections', 'alerts', 'files'])
    expect(settingsSectionsFor(can('use', 'manage-people')).map((section) => section.id)).toEqual(['you', 'koala', 'people', 'connections', 'alerts', 'files'])
    expect(settingsSectionsFor(can('manage-accounts')).map((section) => section.id)).toEqual(['you', 'people', 'alerts', 'files'])
  })
})
