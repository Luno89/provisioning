import { useQuery, useQueryClient } from '@tanstack/react-query'
import { TURN_LOG_CHANNEL, type TurnLogEntry } from '../../engine'
import { heardChange, useSocketEvent } from '../../platform'
import { unreadOf, type Unread } from '../../../shared/lib/unread'
import { KEPT_CHANGED, READ_CHANGED, getKept, getTalk, searchTalk, talkKeys, type FoundMessage, type KeptFromTalk, type TalkProject } from '../api/talk'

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

export function useKept(projectId: string): { kept: KeptFromTalk[] | undefined; unread: Unread | undefined } {
  const query = useQuery({ queryKey: talkKeys.kept(projectId), queryFn: () => getKept(projectId), refetchInterval: TALK_POLL_MS })
  return { kept: query.data, unread: unreadOf({ 'memories of this project': query }) }
}

export interface TalkSearched {
  found: FoundMessage[] | undefined
  more: number
  reading: boolean
  unread: Unread | undefined
}

export function useTalkSearch(projectId: string, words: string): TalkSearched {
  const query = useQuery({ queryKey: talkKeys.search(projectId, words), queryFn: () => searchTalk(projectId, words), enabled: words !== '' })
  return { found: query.data?.found, more: query.data?.more ?? 0, reading: query.isLoading, unread: unreadOf({ messages: query }) }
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
  useSocketEvent<{ projectId: string }>(KEPT_CHANGED, ({ projectId }) => heardChange(client, { queryKey: talkKeys.kept(projectId) }))
  useSocketEvent<TurnLogEntry>(TURN_LOG_CHANNEL, (entry) => (ends(entry) ? moved() : undefined))
}
