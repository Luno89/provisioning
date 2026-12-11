import type { Cluster } from '../types/cluster'

export const deployableTo = (cluster: Pick<Cluster, 'status' | 'provider'>): boolean =>
  cluster.status === 'healthy' || (cluster.provider === 'machine' && (cluster.status === 'stopped' || cluster.status === 'offline'))

export const reportsGpu = (cluster: Pick<Cluster, 'gpus'>): boolean => (cluster.gpus ?? []).some((gpu) => gpu.count > 0)

export const gpusOf = (cluster: Pick<Cluster, 'gpus'>): string =>
  (cluster.gpus ?? []).filter((gpu) => gpu.count > 0).map((gpu) => `${gpu.count} × ${gpu.model}`).join(', ')

const MACHINE_AT_REST: Partial<Record<Cluster['status'], string>> = { stopped: ', started when this deploys', offline: ', offline: this deploys when it comes online' }

export const targetLabel = (cluster: Pick<Cluster, 'name' | 'provider' | 'status' | 'gpus'>): string => {
  const gpu = reportsGpu(cluster) ? ` • ${gpusOf(cluster)}` : ''
  if (cluster.provider === 'machine') return `${cluster.name} (my machine${MACHINE_AT_REST[cluster.status] ?? ''}${gpu})`
  return `${cluster.name} (${cluster.provider}${gpu})`
}
