import type { DeployPlan } from '../api/deployments'
import type { WizardData } from './wizard-defaults'

export const contextPlaceholder = (plan: DeployPlan | undefined, otherwise: string): string =>
  plan?.context?.fits ? `${plan.context.maxContext}, the most that fits` : otherwise

export const contextLimit = (plan: DeployPlan | undefined): number | undefined =>
  plan?.context?.fits ? plan.context.maxContext : undefined

export const contextRefused = (plan: DeployPlan | undefined): boolean => plan?.context?.fits === false

export const planAskOf = (data: WizardData): WizardData => ({ ...data, vllmMaxModelLen: '', tabbyMaxSeqLen: '' })
