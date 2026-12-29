import type { RunningItem } from '../api/running'
import { formatHash } from '../../platform'

export function hashFor(opens: RunningItem['opens']): string {
  switch (opens.kind) {
    case 'chat': return formatHash('chat', [opens.id ?? ''])
    case 'tree': return formatHash('projects', [opens.id ?? ''])
    case 'project': return formatHash('projects', [opens.id ?? ''])
    case 'checks': return formatHash('studio', ['agents'])
    case 'temporal': return formatHash('temporal')
  }
}
