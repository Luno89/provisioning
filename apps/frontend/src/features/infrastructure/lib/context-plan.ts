import type { DeployPlan } from '../api/deployments'
import type { WizardData } from './wizard-defaults'
import { deployPayloadOf } from './deploy-payload'

export const contextLimit = (plan: DeployPlan | undefined): number | undefined =>
  plan?.context && 'maxContext' in plan.context ? plan.context.maxContext : undefined

export const contextPlaceholder = (plan: DeployPlan | undefined, otherwise: string): string => {
  const limit = contextLimit(plan)
  return limit === undefined ? otherwise : `${limit}, the most that fits`
}

export const contextRefused = (plan: DeployPlan | undefined): boolean => plan?.context?.fits === false

export const hasNoContext = (plan: DeployPlan | undefined): boolean => Boolean(plan?.context && 'noContext' in plan.context)

const radianceNamed = (data: WizardData): string => (data.radianceFile.trim() ? data.radianceModel : '')

const modelNamed = (data: WizardData): string =>
  (data.appType === 'vllm' ? data.vllmModel : data.appType === 'tabbyapi' ? data.tabbyModel : data.appType === 'radiance' ? radianceNamed(data) : '').trim()

export const planAskOf = (data: WizardData): string =>
  data.clusterId && modelNamed(data) ? JSON.stringify(deployPayloadOf({ ...data, vllmMaxModelLen: '', tabbyMaxSeqLen: '', radianceMaxModelLen: '' })) : ''

export const planBodyOf = (ask: string): Record<string, unknown> => (ask ? JSON.parse(ask) as Record<string, unknown> : {})
