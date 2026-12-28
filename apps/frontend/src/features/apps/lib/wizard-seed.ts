import type { Cluster } from '../../infrastructure'
import type { AppImageDefaults, AppUiDefaults } from '../api/deployments'
import { deployableTo, reportsGpu } from './deploy-targets'
import type { WizardData } from './wizard-defaults'

const BLANK_IMAGE: AppImageDefaults = { webRepo: '', webTag: '', dbRepo: '', dbTag: '' }

const titled = (appType: string): string => appType.charAt(0).toUpperCase() + appType.slice(1)

export type AppTypeFields = Pick<WizardData, 'appType' | 'clusterId' | 'strategy' | 'name' | 'odooRepo' | 'odooTag' | 'pgRepo' | 'pgTag'>

export function appTypeFields(prev: WizardData, appType: string, config: AppUiDefaults, clusters: readonly Cluster[]): AppTypeFields {
  const strategies = config.strategies ?? []
  const strategy = strategies.includes(prev.strategy) ? prev.strategy : (strategies[0] ?? 'native')
  const defaults = config[strategy] ?? BLANK_IMAGE
  const gpuOnly = config.gpuOnly === true
  const selected = clusters.find((cluster) => cluster.id === prev.clusterId)
  const stillValid = !selected || !gpuOnly || reportsGpu(selected)
  const kept = stillValid ? prev.clusterId : ''
  const withGpu = gpuOnly && !kept ? clusters.filter((cluster) => deployableTo(cluster) && reportsGpu(cluster)) : []
  const clusterId = withGpu.length === 1 ? withGpu[0]!.id : kept
  return {
    appType,
    clusterId,
    strategy,
    name: prev.name === `${titled(prev.appType)}-Production` ? `${titled(appType)}-Production` : prev.name,
    odooRepo: defaults.webRepo,
    odooTag: defaults.webTag,
    pgRepo: defaults.dbRepo,
    pgTag: defaults.dbTag,
  }
}
