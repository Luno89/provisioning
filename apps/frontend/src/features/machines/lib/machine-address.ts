import { formatHash } from '../../platform'

export const MACHINE_TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'agents', label: 'Coding agents' },
  { id: 'models', label: 'Downloaded models' },
  { id: 'details', label: 'Details' },
] as const

export type MachineTab = (typeof MACHINE_TABS)[number]['id']

export const machineTabOf = (named: string | undefined): MachineTab | undefined => MACHINE_TABS.find((tab) => tab.id === named)?.id

export const machinesHash = (): string => formatHash('machines')

export const addMachineHash = (): string => formatHash('machines', ['add'])

export const rentServerHash = (): string => formatHash('machines', ['rent'])

export const machineHash = (id: string, tab: MachineTab = 'overview'): string => formatHash('machines', tab === 'overview' ? [id] : [id, tab])
