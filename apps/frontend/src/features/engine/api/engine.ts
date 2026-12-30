import type { ModelReach } from '@koala/harness-types'
import type { Artifact, ChildSteps, GroupDefinition, HostOperation, NodeTrace } from '@koala/agent-engine/procedure'
import { api } from '../../../api/client'
import { apiPath } from '@koala/engine-core/url-path'
import type { SentAttachment } from '../../files'
import type { RunEnding } from '../lib/run-endings'

export interface AgentInputSchema {
  type?: string
  properties?: Record<string, { type?: string; description?: string }>
  required?: string[]
}

export interface EngineAgent {
  slug: string
  name: string
  description: string
  loop: string
  tools: string[]
  canDelegateTo: string[]
  inputs: AgentInputSchema | null
  mine: boolean
}

export function primaryInput(agent: EngineAgent | undefined): { field: string; label: string } {
  const properties = agent?.inputs?.properties ?? {}
  const field = agent?.inputs?.required?.[0] ?? Object.keys(properties)[0] ?? 'message'
  const labels: Record<string, string> = {
    goal: 'What do you want built?',
    question: 'What do you want to know?',
    task: 'What should it do?',
    message: 'What do you want it to do?',
  }
  return { field, label: labels[field] ?? `${field}?` }
}

export interface StartedRun {
  runId: string
  agentSlug: string
  loopId: string
}

export type EngineEvent =
  | { type: 'run.started'; runId: string; at: string; agentId: string; loopId: string; parentRunId?: string; parentCallId?: string }
  | { type: 'run.finished'; runId: string; at: string; outcome: string; reason?: string }
  | { type: 'node.entered'; runId: string; at: string; nodeId: string }
  | { type: 'node.exited'; runId: string; at: string; nodeId: string; via?: string }
  | { type: 'model.requested'; runId: string; at: string; nodeId: string; model?: string; toolNames: string[] }
  | { type: 'thinking'; runId: string; at: string; nodeId: string; delta: string }
  | { type: 'content'; runId: string; at: string; nodeId: string; delta: string }
  | { type: 'tool.called'; runId: string; at: string; nodeId: string; callId: string; name: string; args: string }
  | { type: 'tool.result'; runId: string; at: string; nodeId: string; callId: string; ok: boolean; digest: string; artifacts?: Artifact[] | undefined; child?: ChildSteps | undefined }
  | { type: 'usage'; runId: string; at: string; nodeId: string; usage: Record<string, unknown> }
  | { type: 'notice'; runId: string; at: string; level: 'info' | 'warn'; message: string; nodeId?: string; choices?: string[]; callId?: string; tool?: string }
  | { type: 'node.traced'; runId: string; at: string; nodeId: string; trace: Record<string, unknown> }
  | { type: 'interrupted'; runId: string; at: string; reason: string }

export type TaskStatus = 'proposed' | 'accepted' | 'running' | 'waiting' | 'done' | 'failed' | 'dropped'

export interface EngineTask {
  id: string
  leafId?: string
  title: string
  intent?: string
  description?: string
  doneMeans: string
  status: TaskStatus
  dependsOn: string[]
  agent?: string
  evidence?: string
  checks?: { command?: string; expects?: string[] }
  ready: boolean
  waitingOn: { id: string; title: string; status: TaskStatus }[]
}

export const engineKeys = {
  agents: () => ['engine', 'agents'] as const,
  traces: (runId: string) => ['engine', 'traces', runId] as const,
  used: (runId: string, finished: boolean) => ['engine', 'used', runId, finished] as const,
  endings: (runIds: readonly string[]) => ['engine', 'endings', ...runIds] as const,
  tasks: () => ['engine', 'tasks'] as const,
  extensions: () => ['engine', 'extensions'] as const,
}

export async function listTasks(): Promise<EngineTask[]> {
  const { data } = await api.get<EngineTask[]>('/engine/tasks')
  return data
}

export async function acceptTask(taskId: string): Promise<void> {
  await api.post(apiPath`/engine/tasks/${taskId}/accept`, {})
}

export async function dropTask(taskId: string): Promise<void> {
  await api.post(apiPath`/engine/tasks/${taskId}/drop`, {})
}

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Mirrors the summary apps/backend/src/engine/routes/engine.ts serves at GET /engine/extensions, which is the authority.
 */
export interface ExtensionSummary {
  id: string
  title: string
  describe: string
  version: string
  enabled: boolean
  alwaysOn: boolean
  authored: boolean
  latest?: string[]
  requires: string[]
  operations: HostOperation[]
  groups: GroupDefinition[]
  tools: string[]
  personas: string[]
  procedures: string[]
}

export async function listExtensions(): Promise<ExtensionSummary[]> {
  const { data } = await api.get<ExtensionSummary[]>('/engine/extensions')
  return data
}

export async function setExtensionEnabled(id: string, enabled: boolean): Promise<ExtensionSummary[]> {
  const { data } = await api.put<ExtensionSummary[]>(apiPath`/engine/extensions/${id}/enabled`, { enabled })
  return data
}

export interface ExtensionDraft {
  id: string
  title: string
  describe?: string
}

export interface ExtensionBundle {
  title?: string
  describe?: string
  tools?: string[]
  personas?: string[]
  procedures?: string[]
}

export interface PublishedOperation {
  id: string
  version: number
  moved: string[]
}

export async function createExtension(draft: ExtensionDraft): Promise<ExtensionSummary[]> {
  const { data } = await api.post<ExtensionSummary[]>('/engine/extensions', draft)
  return data
}

export async function updateExtension(id: string, bundle: ExtensionBundle): Promise<ExtensionSummary[]> {
  const { data } = await api.put<ExtensionSummary[]>(apiPath`/engine/extensions/${id}`, bundle)
  return data
}

export async function deleteExtension(id: string): Promise<ExtensionSummary[]> {
  const { data } = await api.delete<ExtensionSummary[]>(apiPath`/engine/extensions/${id}`)
  return data
}

export async function publishOperation(extension: string, name: string, group: GroupDefinition): Promise<PublishedOperation> {
  const { data } = await api.post<PublishedOperation>(apiPath`/engine/extensions/${extension}/operations`, { name, group })
  return data
}

export async function removeOperation(extension: string, name: string): Promise<ExtensionSummary[]> {
  const { data } = await api.delete<ExtensionSummary[]>(apiPath`/engine/extensions/${extension}/operations/${name}`)
  return data
}

export async function listEngineAgents(): Promise<EngineAgent[]> {
  const { data } = await api.get<EngineAgent[]>('/engine/agents')
  return data
}

export async function startRun(input: {
  agent: string
  message: string
  inputs?: Record<string, unknown>
  conversationId?: string
  modelId?: string
  modelReach?: ModelReach
  procedure?: string
  asks?: string
  attachments?: SentAttachment[]
  messageId?: string
}): Promise<StartedRun> {
  const { data } = await api.post<StartedRun>('/engine/runs', input)
  return data
}

export const DEFAULT_CHAT_AGENT = 'koala'

export const askKoalaIn = (conversationId: string, message: string): Promise<StartedRun> =>
  startRun({ agent: DEFAULT_CHAT_AGENT, message, inputs: { conversationId }, conversationId, messageId: crypto.randomUUID() })

export type ChatModel = { modelId: string } | { problem: string }

export const chatModelKeys = {
  of: (agent: string, modelId: string | null, defaultModelId: string | null) => ['chat-model', agent, modelId, defaultModelId] as const,
}

export async function chatModelOf(agent: string, modelId?: string | null): Promise<ChatModel> {
  const { data } = await api.get<ChatModel>('/engine/chat-model', { params: { agent, ...(modelId ? { modelId } : {}) } })
  return data
}

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `StoredNodeTrace` in apps/backend/src/engine/lib/run-traces.ts.
 */
export interface StoredTrace extends NodeTrace {
  procedureContentName?: string
  agentContentName?: string
  copyContentName?: string
}

export async function listRunTraces(runId: string): Promise<StoredTrace[]> {
  const { data } = await api.get<{ traces: StoredTrace[] }>(apiPath`/engine/runs/${runId}/traces`)
  return data.traces
}

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `UsedVersion` in apps/backend/src/engine/services/RunCopies.ts.
 */
export interface UsedVersion {
  id: string
  name: string
  number?: number
}

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `UsedByRun` in apps/backend/src/engine/services/RunCopies.ts.
 */
export interface UsedByRun {
  procedure?: UsedVersion
  agent?: UsedVersion
  agents: UsedVersion[]
  tools: UsedVersion[]
  servers: UsedVersion[]
}

export async function getRunUsed(runId: string): Promise<UsedByRun | null> {
  const { data } = await api.get<{ used: UsedByRun | null }>(apiPath`/engine/runs/${runId}/used`)
  return data.used
}

export async function listRunEndings(runIds: readonly string[]): Promise<RunEnding[]> {
  const { data } = await api.get<{ endings: RunEnding[] }>('/engine/runs/endings', { params: { ids: runIds.join(',') } })
  return data.endings
}

export async function answerRun(runId: string, nodeId: string, value: unknown): Promise<void> {
  await api.post(apiPath`/engine/runs/${runId}/answer`, { nodeId, value })
}

export async function approveRunCall(
  runId: string,
  input: { callId: string; allowed: boolean; forRun?: boolean; conversationId?: string; tool?: string; auto?: 'agent' | 'tree' },
): Promise<void> {
  await api.post(apiPath`/engine/runs/${runId}/approve`, input)
}

export async function cancelRun(runId: string): Promise<void> {
  await api.post(apiPath`/engine/runs/${runId}/cancel`, {})
}
