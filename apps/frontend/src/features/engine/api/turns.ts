import { api } from '../../../api/client'
import { apiPath } from '@koala/engine-core/url-path'
import type { TurnLogEntry } from '../types/turns'

export const TURN_LOG_CHANNEL = 'turn-log'

export async function readTurn(turnId: string, after: number): Promise<TurnLogEntry[]> {
  return (await api.get<{ entries: TurnLogEntry[] }>(apiPath`/turns/${turnId}`, { params: { after } })).data.entries
}

export async function readRunsUnder(turnId: string, after: number, under: string, alone?: boolean): Promise<{ entries: TurnLogEntry[]; through: number }> {
  return (await api.get<{ entries: TurnLogEntry[]; through: number }>(apiPath`/turns/${turnId}`, { params: { after, under, ...(alone ? { alone } : {}) } })).data
}

export interface RecentTurn {
  turnId: string
  at: string
  agentId?: string | undefined
}

export const turnKeys = {
  recent: () => ['turns', 'recent'] as const,
}

export async function listRecentTurns(): Promise<RecentTurn[]> {
  return (await api.get<{ turns: RecentTurn[] }>('/turns')).data.turns
}
