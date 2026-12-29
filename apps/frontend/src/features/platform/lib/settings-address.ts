import type { SessionPermission } from './permissions'

export const SETTINGS_SECTIONS = [
  { id: 'you', label: 'You' },
  { id: 'koala', label: 'This Koala' },
  { id: 'people', label: 'People' },
  { id: 'connections', label: 'Connections' },
  { id: 'alerts', label: 'Alerts' },
  { id: 'files', label: 'Files and backups' },
] as const

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]['id']

export const settingsSectionOf = (name: string | undefined): SettingsSection | undefined =>
  (name === undefined ? 'you' : SETTINGS_SECTIONS.find((section) => section.id === name)?.id)

export const settingsHash = (section: SettingsSection = 'you'): string => (section === 'you' ? '#/settings' : `#/settings/${section}`)

const SHOWN_TO: Record<SettingsSection, (can: (action: SessionPermission) => boolean) => boolean> = {
  you: () => true,
  koala: (can) => can('use'),
  people: (can) => can('manage-people') || can('manage-accounts'),
  connections: (can) => can('use'),
  alerts: () => true,
  files: () => true,
}

export const settingsSectionsFor = (can: (action: SessionPermission) => boolean) => SETTINGS_SECTIONS.filter((section) => SHOWN_TO[section.id](can))
