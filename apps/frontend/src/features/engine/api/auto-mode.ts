import { api } from '../../../api/client'
import { apiPath } from '@koala/engine-core/url-path'

export const autoModeKeys = {
  agents: () => ['auto-mode', 'agents'] as const,
}

export const listAutoModeAgents = (): Promise<string[]> =>
  api.get<{ agents: string[] }>('/auto-mode').then((r) => r.data.agents)

export const setAgentAutoMode = (slug: string, on: boolean): Promise<string[]> =>
  api.put<{ agents: string[] }>(apiPath`/auto-mode/agents/${slug}`, { on }).then((r) => r.data.agents)

export const setConversationAutoMode = (conversationId: string, on: boolean): Promise<boolean> =>
  api.put<{ autoMode: boolean }>(apiPath`/auto-mode/conversations/${conversationId}`, { on }).then((r) => r.data.autoMode)

export const setTreeAutoMode = (treeId: string, on: boolean): Promise<boolean> =>
  api.put<{ autoMode: boolean }>(apiPath`/auto-mode/trees/${treeId}`, { on }).then((r) => r.data.autoMode)
