import { GPU_VENDOR_LABELS } from '@koala/engine-core/machine-gpus'
import type { Cluster } from '../../infrastructure'
import type { Deployment } from '../types/deployment'
import { gpuChoicesOf, type GpuVendor } from './gpu-choices'

type Machine = Pick<Cluster, 'name' | 'machineId' | 'gpus' | 'gpuProblems' | 'gpusWithoutDriver'>

export interface RecognitionPicks {
  options: { value: string; label: string }[]
  problem?: string
  gone?: true
}

const vendorOf = (pick: unknown): GpuVendor | undefined => (pick === 'nvidia' || pick === 'amd' ? pick : undefined)

export function recognitionPicks(machine: Machine, picked: string): RecognitionPicks {
  const { vendors, problem } = gpuChoicesOf(machine, { until: 'Photo recognition runs on the CPU there until then.' })
  const vendor = vendorOf(picked)
  const gone = vendor !== undefined && !vendors.some((choice) => choice.vendor === vendor)
  return {
    options: [
      { value: 'none', label: 'CPU' },
      ...vendors.map((choice) => ({ value: choice.vendor, label: `One ${choice.label} GPU` })),
      ...(gone ? [{ value: vendor, label: `One ${GPU_VENDOR_LABELS[vendor]} GPU, which ${machine.name} cannot give now` }] : []),
    ],
    ...(problem ? { problem } : {}),
    ...(gone ? { gone: true as const } : {}),
  }
}

export function recognitionPlace({ immichGpu, gpuResource }: Pick<Deployment, 'immichGpu' | 'gpuResource'>, machine: Machine | undefined): string {
  const vendor = vendorOf(immichGpu)
  if (!vendor) return 'the CPU'
  const card = (machine?.gpus ?? []).find((gpu) => gpu.vendor === vendor && gpu.runtime && (!gpuResource || gpu.resource === gpuResource))
  if (!machine || !card) return `one ${GPU_VENDOR_LABELS[vendor]} GPU`
  return card.count > 1 ? `one of ${machine.name}'s ${card.model} GPUs` : `${machine.name}'s ${card.model} GPU`
}

export function recognitionSaid(app: Pick<Deployment, 'immichGpu' | 'gpuResource' | 'status' | 'healthReason'>, machine: Machine | undefined): string {
  const runs = app.status === 'running' && !app.healthReason
  return `Smart search and face recognition ${runs ? 'run' : 'are set to run'} on ${recognitionPlace(app, machine)}.`
}
