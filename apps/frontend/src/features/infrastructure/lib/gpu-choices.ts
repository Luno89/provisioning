/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `gpuDeployRefusal` in apps/backend/src/infrastructure/lib/cluster-gpus.ts, which refuses a deploy with these words.
 */

export type GpuVendor = 'nvidia' | 'amd'

interface ReportedGpu { vendor: string; model: string; count: number; runtime: boolean }

interface GpuWithoutDriver { vendor: string; device: string; count: number }

export interface GpuReport {
  name: string
  machineId?: string | undefined
  gpus?: readonly ReportedGpu[] | undefined
  gpuProblems?: readonly string[] | undefined
  gpusWithoutDriver?: readonly GpuWithoutDriver[] | undefined
}

export interface VendorChoice { vendor: GpuVendor; label: string; counts: string[] }

export interface GpuChoices { vendors: VendorChoice[]; problem?: string }

const VENDORS: readonly { vendor: GpuVendor; label: string }[] = [{ vendor: 'nvidia', label: 'NVIDIA' }, { vendor: 'amd', label: 'AMD' }]

const CDI_HINT = 'Run the command from My Machines again on it, which offers to install it (the NVIDIA Container Toolkit).'

const plural = (count: number, label: string): string => `${count} ${label} GPU${count === 1 ? '' : 's'}`

const countOf = (gpus: readonly ReportedGpu[], vendor: GpuVendor, usable: boolean): number =>
  gpus.filter((gpu) => gpu.vendor === vendor && (!usable || gpu.runtime)).reduce((sum, gpu) => sum + gpu.count, 0)

export interface ServerNeeds { runsOn?: readonly GpuVendor[]; instead?: readonly { label: string; runsOn: readonly GpuVendor[] }[]; until?: string }

const insteadOf = (gpus: readonly ReportedGpu[], instead: ServerNeeds['instead']): string | undefined => {
  const sentences = (instead ?? []).flatMap((server) => {
    const on = VENDORS.filter(({ vendor }) => server.runsOn.includes(vendor) && countOf(gpus, vendor, true) > 0)
    if (!on.length) return []
    const usable = on.reduce((sum, { vendor }) => sum + countOf(gpus, vendor, true), 0)
    return [`${server.label} runs on its ${on.map((entry) => entry.label).join(' and ')} GPU${usable === 1 ? '' : 's'}: deploy it instead`]
  })
  return sentences.length ? sentences.join('; ') : undefined
}

export function gpuChoicesOf(cluster: GpuReport, { runsOn = ['nvidia', 'amd'], instead, until = 'It cannot run there until then.' }: ServerNeeds = {}): GpuChoices {
  const refused = (why: string): GpuChoices => ({ vendors: [], problem: `${why} ${until}` })
  if (cluster.machineId === undefined) return refused(`Only a machine's own cluster runs apps on GPUs, and ${cluster.name} is not one.`)
  if (!cluster.gpus) return refused(`${cluster.name} has not said which GPUs it has: its agent is from before GPUs were reported, or it has not connected since. Once it connects with a current agent, it says.`)
  const { gpus } = cluster
  const offered = VENDORS.filter((entry) => runsOn.includes(entry.vendor))
  const bare = (cluster.gpusWithoutDriver ?? []).flatMap((gpu) => {
    const known = offered.find((entry) => entry.vendor === gpu.vendor)
    return known ? [`${gpu.count} × ${known.label} ${gpu.device}`] : []
  })
  const withoutDriver = bare.length ? `${cluster.name} has ${bare.join(', ')} whose driver is not installed.` : undefined
  if (gpus.length === 0 && withoutDriver) return refused(withoutDriver)
  if (gpus.length === 0) return refused(`${cluster.name} shows no GPU: ${cluster.gpuProblems?.length ? cluster.gpuProblems.join('; ') : 'no NVIDIA or AMD GPU answers there, so apps there cannot be given one'}.`)
  const vendors = offered.flatMap(({ vendor, label }) => {
    const usable = countOf(gpus, vendor, true)
    return usable > 0 ? [{ vendor, label, counts: Array.from({ length: usable }, (_, at) => String(at + 1)) }] : []
  })
  if (vendors.length) return { vendors }
  const present = offered.find(({ vendor }) => countOf(gpus, vendor, false) > 0)
  if (!present && withoutDriver) return refused(withoutDriver)
  if (present) return refused(`${cluster.name} has ${plural(countOf(gpus, present.vendor, false), present.label)}, and pods there cannot be given them yet: NVIDIA's CDI support is not installed. ${CDI_HINT}`)
  const missing = `${cluster.name} has no ${offered.map((entry) => entry.label).join(' or ')} GPU (it has ${gpus.map((gpu) => `${gpu.count} × ${gpu.model}`).join(', ')}).`
  const elsewhere = insteadOf(gpus, instead)
  if (elsewhere) return { vendors: [], problem: `${missing} ${elsewhere}, or pick another machine that has an ${offered.map((entry) => entry.label).join(' or ')} GPU.` }
  return refused(missing)
}

const MODEL_SERVERS = {
  vllm: { label: 'vLLM', runsOn: ['nvidia', 'amd'] },
  tabbyapi: { label: 'TabbyAPI', runsOn: ['nvidia'] },
  radiance: { label: 'Radiance', runsOn: ['amd'] },
} as const satisfies Record<string, { label: string; runsOn: readonly GpuVendor[] }>

export type ModelServer = keyof typeof MODEL_SERVERS

export const serverChoicesOf = (server: ModelServer, machine: GpuReport): GpuChoices =>
  gpuChoicesOf(machine, {
    runsOn: MODEL_SERVERS[server].runsOn,
    instead: Object.entries(MODEL_SERVERS).filter(([other]) => other !== server).map(([, needs]) => needs),
  })

interface Pick { value: string; label: string }

export interface GpuPicks { vendors: Pick[]; counts: Pick[]; problem?: string }

const withGiven = (offered: Pick[], given: Pick, machine: GpuReport | undefined): Pick[] =>
  offered.some((pick) => pick.value === given.value) ? offered : [...offered, machine ? { ...given, label: `${given.label}, which ${machine.name} cannot give now` } : given]

const countPick = (count: string): Pick => ({ value: count, label: `${count} GPU${count === '1' ? '' : 's'}` })

export function gpuPicksOf(server: ModelServer, machine: GpuReport | undefined, given: { vendor: GpuVendor; count: string }): GpuPicks {
  const { vendors, problem } = machine ? serverChoicesOf(server, machine) : { vendors: [], problem: 'Koala does not know the machine this app runs on, so it cannot say which GPUs it has.' }
  const label = VENDORS.find((entry) => entry.vendor === given.vendor)!.label
  return {
    vendors: withGiven(vendors.map((choice) => ({ value: choice.vendor, label: choice.label })), { value: given.vendor, label }, machine),
    counts: withGiven((vendors.find((choice) => choice.vendor === given.vendor)?.counts ?? []).map(countPick), countPick(given.count), machine),
    ...(problem ? { problem } : {}),
  }
}

export function countOnVendor(server: ModelServer, machine: GpuReport | undefined, asked: { vendor: GpuVendor; count: string }): string {
  const counts = (machine ? serverChoicesOf(server, machine).vendors : []).find((choice) => choice.vendor === asked.vendor)?.counts ?? []
  return counts.includes(asked.count) ? asked.count : counts[0] ?? asked.count
}

export function chosenGpus(choices: GpuChoices, asked: { vendor: GpuVendor; count: string }): { vendor: GpuVendor; count: string } {
  const vendor = choices.vendors.find((choice) => choice.vendor === asked.vendor) ?? choices.vendors[0]
  if (vendor?.counts.includes(asked.count)) return { vendor: vendor.vendor, count: asked.count }
  return { vendor: vendor?.vendor ?? asked.vendor, count: vendor?.counts[0] ?? '' }
}
