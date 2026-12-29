import type { HomeOpens } from '../api/home'
import { appHash } from '../../apps'
import { machineHash } from '../../machines'
import { formatHash, settingsHash } from '../../platform'
import { projectHash } from '../../projects'

export function hashOf(opens: HomeOpens): string {
  switch (opens.kind) {
    case 'chat': return formatHash('chat', [opens.id])
    case 'plan': return projectHash({ id: opens.id, tab: 'talk' })
    case 'story': return projectHash({ id: opens.treeId, tab: 'board', branchId: opens.branchId, leafId: opens.leafId })
    case 'project': return projectHash({ id: opens.id, tab: opens.tab ?? 'talk' })
    case 'room': return projectHash({ id: opens.projectId, tab: 'talk', room: opens.room })
    case 'app': return appHash(opens.id, opens.tab)
    case 'machine': return machineHash(opens.id, opens.tab)
    case 'settings': return settingsHash(opens.section)
    case 'agents': return formatHash('agents')
    case 'activity': return formatHash('activity')
  }
}

export function goSaid(opens: HomeOpens): string {
  switch (opens.kind) {
    case 'chat': return 'Open the chat'
    case 'plan': return 'Open the plan'
    case 'story': return 'Open the story'
    case 'project': return opens.tab === 'releases' ? 'Open its releases' : 'Open the project'
    case 'room': return 'Open the room'
    case 'app': return opens.tab === 'people' ? 'Open its people' : 'Open the app'
    case 'machine': return 'Open its machine'
    case 'settings': return 'See Koala\'s health'
    case 'agents': return 'Open Agents'
    case 'activity': return 'See what ran'
  }
}
