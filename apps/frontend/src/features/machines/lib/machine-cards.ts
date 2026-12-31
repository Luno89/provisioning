import type { Cluster } from '../../infrastructure'
import type { ClusterRow } from '../../monitoring'
import { gpuLines } from '../../../shared/lib/gpu-lines'
import type { LocalAgentDevice } from '../api'

export interface MachineCard {
  id: string
  name: string
  own: boolean
  device?: LocalAgentDevice
  cluster?: Cluster
  health?: ClusterRow
}

export type Measured = 'reading' | 'unread' | 'read'

export const onlineSaid = (device: Pick<LocalAgentDevice, 'online' | 'lastSeenAt'>): string =>
  (device.online ? 'Online' : device.lastSeenAt ? `Offline, last seen ${new Date(device.lastSeenAt).toLocaleString()}` : 'Offline')

const card = (id: string, name: string, device: LocalAgentDevice | undefined, cluster: Cluster | undefined, health: ClusterRow | undefined): MachineCard => ({
  id,
  name,
  own: health?.own === true,
  ...(device ? { device } : {}),
  ...(cluster ? { cluster } : {}),
  ...(health ? { health } : {}),
})

export function machineCards(devices: readonly LocalAgentDevice[], clusters: readonly Cluster[], health: readonly ClusterRow[]): MachineCard[] {
  const healthOf = new Map(health.map((row) => [row.id, row]))
  const withMachine = devices.map((device) => {
    const cluster = clusters.find((one) => one.machineId === device.id)
    return card(device.id, device.name, device, cluster, cluster && healthOf.get(cluster.id))
  })
  const known = new Set(devices.map((device) => device.id))
  const without = clusters
    .filter((cluster) => cluster.machineId === undefined || !known.has(cluster.machineId))
    .map((cluster) => card(cluster.id, cluster.name, undefined, cluster, healthOf.get(cluster.id)))
  return [...withMachine, ...without].sort((a, b) => Number(b.own) - Number(a.own) || a.name.localeCompare(b.name))
}

export const machineAt = (cards: readonly MachineCard[], id: string): MachineCard | undefined =>
  cards.find((one) => one.id === id) ?? cards.find((one) => one.cluster?.id === id)

export const gpusSaid = (machine: MachineCard): string[] =>
  [...new Set([...(machine.device ? gpuLines(machine.device) : []), ...(machine.cluster ? gpuLines(machine.cluster) : [])])]

const counted =(count: number, one: string): string => `${count} ${one}${count === 1 ? '' : 's'}`

export function runningSaid(machine: MachineCard): string {
  return [
    ...(machine.health ? [counted(machine.health.apps, 'app')] : []),
    ...(machine.device ? [counted(machine.device.agents.length, 'coding agent')] : []),
  ].join(' · ')
}
