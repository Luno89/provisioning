import type { LocalCandidate } from '../api'
import type { AppDeployPreset } from '../../platform'

export type LocalGpuVendor = 'nvidia' | 'amd'

interface ClusterGpu { vendor: string; model: string; memoryMiB: number; runtime: boolean; count: number }

export function vendorsOf(cluster: { gpus?: readonly ClusterGpu[] | undefined }): LocalGpuVendor[] {
  const order: LocalGpuVendor[] = ['nvidia', 'amd']
  return order.filter((vendor) =>
    (cluster.gpus ?? []).some((gpu) => gpu.vendor === vendor && gpu.runtime && gpu.count > 0))
}

export function localRunName(repo: string): string {
  return repo.split('/').pop() ?? repo
}

export function engineLabel(engine: LocalCandidate['engine']): string {
  return engine === 'vllm' ? 'vLLM' : engine === 'tabbyapi' ? 'TabbyAPI' : 'Radiance'
}

/** TabbyAPI needs a quantization branch and Radiance a .rad file: the wizard picks those. */
export function needsVariant(engine: LocalCandidate['engine']): boolean {
  return engine !== 'vllm'
}

export function presetForCandidate(candidate: LocalCandidate, clusterId: string, vendor: LocalGpuVendor): AppDeployPreset {
  const base: AppDeployPreset = { appType: candidate.engine, strategy: 'native', clusterId, name: localRunName(candidate.repo) }
  if (candidate.engine === 'vllm') {
    return { ...base, vllmModel: candidate.repo, vllmGpuVendor: vendor, vllmGpuCount: '1', vllmToolCallingEnabled: true }
  }
  if (candidate.engine === 'tabbyapi') {
    return { ...base, tabbyModel: candidate.repo, tabbyGpuCount: '1' }
  }
  return { ...base, radianceModel: candidate.repo, radianceGpuCount: '1' }
}