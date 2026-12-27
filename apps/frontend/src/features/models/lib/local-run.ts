import type { LocalCandidate, LocalEngine, UnsearchedEngine } from '../api'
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

export function freeRunName(repo: string, taken: readonly string[]): string {
  const own = localRunName(repo)
  if (!taken.includes(own)) return own
  const published = repo.replaceAll('/', '-')
  let name = published
  for (let count = 2; taken.includes(name); count++) name = `${published}-${count}`
  return name
}

interface ServingApp {
  clusterId: string
  appType: string
  vllmModel?: unknown
  tabbyModel?: unknown
  tabbyRevision?: unknown
  radianceModel?: unknown
  radianceFile?: unknown
}

const servedBy = (app: ServingApp): { repo: unknown; variant?: unknown } => {
  if (app.appType === 'tabbyapi') return { repo: app.tabbyModel, variant: app.tabbyRevision }
  if (app.appType === 'radiance') return { repo: app.radianceModel, variant: app.radianceFile }
  return { repo: app.vllmModel }
}

export function appServing<App extends ServingApp>(candidate: LocalCandidate, clusterId: string, apps: readonly App[]): App | undefined {
  return apps.find((app) => {
    if (app.clusterId !== clusterId || app.appType !== candidate.engine) return false
    const served = servedBy(app)
    return served.repo === candidate.repo && (served.variant || undefined) === (candidate.revision ?? candidate.file)
  })
}

export function engineLabel(engine: LocalEngine): string {
  return engine === 'vllm' ? 'vLLM' : engine === 'tabbyapi' ? 'TabbyAPI' : 'Radiance'
}

export function unsearchedReads(unsearched: readonly UnsearchedEngine[]): { what: string; problem: string }[] {
  const engines = new Map<string, string[]>()
  for (const { engine, problem } of unsearched) engines.set(problem, [...(engines.get(problem) ?? []), engineLabel(engine)])
  return [...engines].map(([problem, labels]) => ({ what: `${labels.join(' and ')} models on Hugging Face`, problem }))
}

export function needsVariant(engine: LocalEngine): boolean {
  return engine !== 'vllm'
}

export function presetForCandidate(candidate: LocalCandidate, clusterId: string, vendor: LocalGpuVendor, name = localRunName(candidate.repo)): AppDeployPreset {
  const base: AppDeployPreset = { appType: candidate.engine, strategy: 'native', clusterId, name }
  if (candidate.engine === 'vllm') {
    return { ...base, vllmModel: candidate.repo, vllmGpuVendor: vendor, vllmGpuCount: '1', vllmToolCallingEnabled: true }
  }
  if (candidate.engine === 'tabbyapi') {
    return { ...base, tabbyModel: candidate.repo, tabbyGpuCount: '1', ...(candidate.onMachine ? { tabbyRevision: candidate.revision ?? '' } : {}) }
  }
  return { ...base, radianceModel: candidate.repo, radianceGpuCount: '1', ...(candidate.file ? { radianceFile: candidate.file } : {}) }
}
