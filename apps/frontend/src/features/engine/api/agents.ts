import type { ImageContent } from '../types/image'
import { api } from '../../../api/client'
import { apiPath } from '@koala/engine-core/url-path'
import { savedOver, type DeletedDefinition } from './definition-versions'

export interface AgentImage {
  state: 'ready' | 'building' | 'failed' | 'unbuilt'
  reference: string
  detail?: string
  base?: string
  contents?: ImageContent[]
}

export interface AgentEnvironment {
  terminal?: boolean
  filesystem?: boolean
  egress?: boolean
  git?: boolean
  languages?: string[]
  workspace?: boolean
}

export interface Agent {
  slug: string
  ownerId?: string
  name: string
  description: string
  version: string
  contentName?: string | undefined
  prompt: string
  guidance: string
  returns: string
  failures: { when: string; says: string }[]
  procedure: string
  tools: string[]
  maxEffect?: 'read' | 'propose' | 'write'
  servers?: string[]
  agents?: string[]
  environment: AgentEnvironment
  model?: { endpointId?: string | null; reasoningEffort?: string; replyCeiling?: number }
  concludeAfterMinutes?: number
  interface?: { inputs?: unknown; outputs?: string[] }
  mine: boolean
  recallsMemories?: boolean
  usedBy?: AgentUsage[]
  toolSources?: SourcedTool[]
  serverSources?: SourcedTool[]
  handOffSources?: SourcedTool[]
  image?: AgentImage
}

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `SourcedTool` in packages/agent-engine/src/agent/grants.ts.
 */
export interface SourcedTool {
  tool: string
  source: 'shipped' | 'granted' | 'revoked'
}

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `AgentUsage` in apps/backend/src/engine/lib/agent-usage.ts.
 */
export interface AgentUsage {
  kind: 'chat' | 'platform' | 'tree-type' | 'procedure' | 'hand-off'
  by: string
}

export interface GrantableTool {
  name: string
  summary: string
  binding: string
  effect: 'read' | 'write' | 'propose'
  needs: string[]
}

export const agentKeys = {
  all: ['agents'] as const,
  one: (slug: string) => ['agents', slug] as const,
  tools: ['agents', 'tools'] as const,
  deleted: ['agents', 'deleted'] as const,
}

export interface Grantable {
  tools: GrantableTool[]
  languages: string[]
}

export async function listGrantableTools(): Promise<Grantable> {
  const { data } = await api.get<Grantable>('/agents/tools')
  return data
}

export async function listAgents(): Promise<Agent[]> {
  const { data } = await api.get<{ agents: Agent[] }>('/agents')
  return data.agents
}

export async function getAgent(slug: string): Promise<Agent> {
  const { data } = await api.get<{ agent: Agent }>(apiPath`/agents/${slug}`)
  return data.agent
}

export async function listDeletedAgents(): Promise<DeletedDefinition[]> {
  const { data } = await api.get<{ deleted: DeletedDefinition[] }>('/agents')
  return data.deleted
}

export async function saveAgent(agent: Agent): Promise<Agent> {
  const { mine: _mine, image: _image, contentName, ...body } = agent
  const { data } = await api.put<{ agent: Agent }>(apiPath`/agents/${agent.slug}`, body, savedOver(contentName))
  return data.agent
}

export async function restoreAgent(slug: string, version: string, from?: string): Promise<Agent> {
  const { data } = await api.post<{ agent: Agent }>(apiPath`/agents/${slug}/versions/${version}/restore`, {}, savedOver(from))
  return data.agent
}

export async function deleteAgent(slug: string): Promise<void> {
  await api.delete(apiPath`/agents/${slug}`)
}
