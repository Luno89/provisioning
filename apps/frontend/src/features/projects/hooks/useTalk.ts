import { useQuery, useQueryClient } from '@tanstack/react-query'
import { TURN_LOG_CHANNEL, type TurnLogEntry } from '../../engine'
import { heardChange, useSocketEvent } from '../../platform'
import { unreadOf, type Unread } from '../../../shared/lib/unread'
import { READ_CHANGED, getTalk, talkKeys, type TalkProject } from '../api/talk'

const TALK_POLL_MS = 30_000

export interface TalkRead {
  projects: TalkProject[] | undefined
  settled: boolean
  unread: Unread | undefined
  of: (projectId: string | undefined) => TalkProject | undefined
}

export function useTalk(): TalkRead {
  const query = useQuery({ queryKey: talkKeys.all(), queryFn: getTalk, refetchInterval: TALK_POLL_MS })
  const projects = query.data?.projects
  return {
    projects,
    settled: !query.isPending,
    unread: unreadOf({ 'unread messages': query }),
    of: (projectId) => projects?.find((project) => project.id === projectId),
  }
}

const ends = (entry: TurnLogEntry): boolean =>
  entry.events.some((event) => event.runId === entry.turnId && (event.type === 'run.finished' || event.type === 'interrupted'))

export function useTalkChanges(): void {
  const client = useQueryClient()
  const moved = () => heardChange(client, { queryKey: talkKeys.all() })
  useSocketEvent('conversation-message', moved)
  useSocketEvent('conversation-notice', moved)
  useSocketEvent('message-changed', moved)
  useSocketEvent(READ_CHANGED, moved)
  useSocketEvent<TurnLogEntry>(TURN_LOG_CHANNEL, (entry) => (ends(entry) ? moved() : undefined))
}
