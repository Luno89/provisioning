import type { ModelProvider } from '../api'
import type { MachineRow } from '../../machines'

export type FirstModelStep = 'none' | 'connect' | 'choose'

export function firstModelStep(models: readonly ModelProvider[], defaultModelId: string | null | undefined, machines: readonly MachineRow[] = []): FirstModelStep {
  if (defaultModelId) return 'none'
  return models.length === 0 && !machines.some((row) => row.ready) ? 'connect' : 'choose'
}
