import { formatHash } from '../../platform'

export const APP_TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'people', label: 'People' },
  { id: 'settings', label: 'Settings' },
  { id: 'logs', label: 'Logs' },
  { id: 'details', label: 'Details' },
] as const

export type AppTab = (typeof APP_TABS)[number]['id']

export const appTabOf = (named: string | undefined): AppTab | undefined => APP_TABS.find((tab) => tab.id === named)?.id

export const newAppHash = (appType?: string): string => formatHash('apps', appType === undefined ? ['new'] : ['new', appType])

export const openNewApp = (appType: string): void => { window.location.hash = newAppHash(appType) }

export const appHash =(id: string, tab: AppTab = 'overview'): string => formatHash('apps', tab === 'overview' ? [id] : [id, tab])
