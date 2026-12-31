import type { Cluster } from '../../infrastructure'

export const deployableTo = (cluster: Pick<Cluster, 'status' | 'machineId'>): boolean =>
  cluster.status === 'healthy' || (cluster.machineId !== undefined && (cluster.status === 'stopped' || cluster.status === 'offline'))

export const reportsGpu = (cluster: Pick<Cluster, 'gpus'>): boolean => (cluster.gpus ?? []).some((gpu) => gpu.count > 0)

export const gpusOf = (cluster: Pick<Cluster, 'gpus'>): string =>
  (cluster.gpus ?? []).filter((gpu) => gpu.count > 0).map((gpu) => `${gpu.count} × ${gpu.model}`).join(', ')

const MACHINE_AT_REST: Partial<Record<Cluster['status'], string>> = { stopped: ', started when this deploys', offline: ', offline: this deploys when it comes online' }

export const targetLabel = (cluster: Pick<Cluster, 'name' | 'machineId' | 'status' | 'gpus'>): string => {
  const gpu = reportsGpu(cluster) ? ` • ${gpusOf(cluster)}` : ''
  if (cluster.machineId !== undefined) return `${cluster.name} (my machine${MACHINE_AT_REST[cluster.status] ?? ''}${gpu})`
  return reportsGpu(cluster) ? `${cluster.name} (${gpusOf(cluster)})` : cluster.name
}
