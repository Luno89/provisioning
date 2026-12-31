import type { AppRow } from '../../monitoring'
import type { Deployment } from '../types/deployment'

export function appRows(deployments: readonly Deployment[], health: readonly AppRow[]): Array<{ deployment: Deployment; health?: AppRow }> {
  const byId = new Map(health.map((row) => [row.id, row]))
  const order = new Map(health.map((row, index) => [row.id, index]))
  return [...deployments]
    .sort((a, b) => (order.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.id) ?? Number.MAX_SAFE_INTEGER) || a.name.localeCompare(b.name))
    .map((deployment) => {
      const row = byId.get(deployment.id)
      return row ? { deployment, health: row } : { deployment }
    })
}
