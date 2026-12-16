import type { DeployPlan } from '../api/deployments'
import type { WizardData } from './wizard-defaults'
import { deployPayloadOf } from './deploy-payload'

export const contextPlaceholder = (plan: DeployPlan | undefined, otherwise: string): string =>
  plan?.context?.fits ? `${plan.context.maxContext}, the most that fits` : otherwise

export const contextLimit = (plan: DeployPlan | undefined): number | undefined =>
  plan?.context?.fits ? plan.context.maxContext : undefined

export const contextRefused = (plan: DeployPlan | undefined): boolean => plan?.context?.fits === false

const modelNamed = (data: WizardData): string =>
  (data.appType === 'vllm' ? data.vllmModel : data.appType === 'tabbyapi' ? data.tabbyModel : data.appType === 'radiance' ? data.radianceModel : '').trim()

export const planAskOf = (data: WizardData): string =>
  data.clusterId && modelNamed(data) ? JSON.stringify(deployPayloadOf({ ...data, vllmMaxModelLen: '', tabbyMaxSeqLen: '', radianceMaxModelLen: '' })) : ''

export const planBodyOf = (ask: string): Record<string, unknown> => (ask ? JSON.parse(ask) as Record<string, unknown> : {})
