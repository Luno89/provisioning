import type { ModelProvider } from '../api'
import { deployedModelName } from './model-label'

export interface ModelVendorGroup {
  key: string
  label: string
  models: ModelProvider[]
  free?: boolean
}

export interface ModelGroup {
  key: string
  label: string
  models: ModelProvider[]
  vendors: ModelVendorGroup[]
  ungrouped: ModelProvider[]
  local: boolean
  inUse: boolean
}

export interface GroupRanking {
  defaultModelId?: string | null | undefined
  selectedModelId?: string | null | undefined
}

export const sourceOf = (m: ModelProvider): string =>
  m.sourceLabel ?? (m.source === 'deployment' ? (m.kind === 'tabbyapi' ? 'TabbyAPI' : m.kind === 'radiance' ? 'Radiance' : 'vLLM') : 'Custom')

export function vendorOf(m: ModelProvider): string | undefined {
  if (m.source === 'deployment') return undefined
  const slash = m.model.indexOf('/')
  return slash > 0 ? m.model.slice(0, slash) : undefined
}

export const isLocal = (m: ModelProvider): boolean =>
  m.source === 'deployment' || m.isMesh === true

export const isFree = (m: ModelProvider): boolean =>
  m.pricing !== undefined && m.pricing.promptPerMTok === 0 && m.pricing.completionPerMTok === 0

export function formatPrice(m: ModelProvider): string | undefined {
  if (!m.pricing) return undefined
  if (isFree(m)) return 'free'
  const money = (n: number) => (n < 1 ? `$${n.toFixed(2)}` : `$${Math.round(n)}`)
  return `${money(m.pricing.promptPerMTok)}/${money(m.pricing.completionPerMTok)}`
}

export const FREE_GROUP_LABEL = 'Free'

export function formatIntelligence(m: ModelProvider): string | undefined {
  if (m.intelligence === undefined) return undefined
  return Number.isInteger(m.intelligence) ? String(m.intelligence) : m.intelligence.toFixed(1)
}

export function formatContext(tokens: number | undefined): string | undefined {
  if (!tokens) return undefined
  if (tokens < 1_000_000) return `${Math.round(tokens / 1000)}k`
  const millions = tokens / 1_000_000
  return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M`
}

export interface TieredModels {
  local: ModelGroup[]
  provisioned: ModelGroup[]
}

export function tierModels(
  models: readonly ModelProvider[],
  ranking: GroupRanking = {},
): TieredModels {
  const groups = groupModels(models, ranking)
  return {
    local: groups.filter((g) => g.local),
    provisioned: groups.filter((g) => !g.local),
  }
}

export function groupModels(
  models: readonly ModelProvider[],
  ranking: GroupRanking = {},
): ModelGroup[] {
  const pinned = new Set(
    [ranking.defaultModelId, ranking.selectedModelId].filter((id): id is string => !!id),
  )
  const byLabel = new Map<string, ModelGroup>()
  const vendorsBySource = new Map<string, Map<string, ModelProvider[]>>()

  for (const m of models) {
    const label = sourceOf(m)
    if (!byLabel.has(label)) {
      byLabel.set(label, {
        key: label, label, models: [], vendors: [], ungrouped: [], local: false, inUse: false,
      })
      vendorsBySource.set(label, new Map())
    }
    const group = byLabel.get(label)!
    group.models.push(m)
    if (isLocal(m)) group.local = true
    if (pinned.has(m.id)) group.inUse = true

    const vendor = vendorOf(m)
    if (vendor === undefined) {
      group.ungrouped.push(m)
    } else {
      const vendors = vendorsBySource.get(label)!
      if (!vendors.has(vendor)) vendors.set(vendor, [])
      vendors.get(vendor)!.push(m)
    }
  }

  for (const [label, group] of byLabel) {
    const freeModels = group.models.filter(isFree)
    const vendors = [...vendorsBySource.get(label)!.entries()]
      .map(([vendor, vendorModels]) => ({
        key: `${label}/${vendor}`,
        label: vendor,
        models: vendorModels.filter((m) => !isFree(m)),
      }))
      .filter((v) => v.models.length > 0)
      .sort((a, b) => a.label.localeCompare(b.label))

    group.vendors = freeModels.length > 0
      ? [{ key: `${label}/__free`, label: FREE_GROUP_LABEL, models: freeModels, free: true }, ...vendors]
      : vendors
    group.ungrouped = group.ungrouped.filter((m) => !isFree(m))
  }

  const tier = (g: ModelGroup): number => (g.local ? 0 : g.inUse ? 1 : 2)

  return [...byLabel.values()].sort(
    (a, b) => tier(a) - tier(b) || a.label.localeCompare(b.label),
  )
}

export function modelRowLabel(m: ModelProvider, underVendor = false): string {
  const vendor = underVendor ? vendorOf(m) : undefined
  if (vendor && m.model.startsWith(`${vendor}/`)) return m.model.slice(vendor.length + 1)
  return deployedModelName(m)
}
