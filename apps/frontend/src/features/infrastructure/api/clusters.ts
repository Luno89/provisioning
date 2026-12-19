import { useQuery } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import { api, API_BASE } from '../../../api/client'
import { apiPath } from '@koala/engine-core/url-path'
import type { Cluster, GpuStatus } from '../types/cluster'

export const clusterKeys = {
  all: ['clusters'] as const,
  list: () => [...clusterKeys.all, 'list'] as const,
  gpu: (id: string) => ['cluster-gpu', id] as const,
}

export const listClusters = (): Promise<Cluster[]> =>
  api.get<Cluster[]>('/clusters').then((r) => r.data)

const GPU_REFETCH_MS = 10_000

export const getGpuStatus = async (id: string): Promise<GpuStatus | null> => {
  try {
    return (await api.get<GpuStatus>(apiPath`/clusters/${id}/gpu-status`)).data
  } catch (err) {
    if (isAxiosError(err) && err.response?.status === 404) return null
    throw err
  }
}

export function useGpuStatus(id: string) {
  return useQuery({
    queryKey: clusterKeys.gpu(id),
    queryFn: () => getGpuStatus(id),
    refetchInterval: GPU_REFETCH_MS,
  })
}

export const clusterDashboardUrl = (clusterId: string, serviceName: string): string =>
  API_BASE + apiPath`/clusters/${clusterId}/proxy/${serviceName}/`
