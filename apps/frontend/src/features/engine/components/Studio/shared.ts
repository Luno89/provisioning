import { useMutation, useQuery, useQueryClient, useSuspenseQuery, keepPreviousData, type QueryClient } from '@tanstack/react-query'
import type { GroupDefinition, NodeCategory, Procedure } from '@koala/agent-engine/procedure'
import {
  checkProcedureOnServer,
  deleteProcedure,
  getProcedure,
  getTrackRecords,
  listProcedures,
  procedureKeys,
  restoreProcedure,
  saveProcedure,
  type OpenProcedure,
} from '../../api/procedures'
import { compareVersions, DEFINITION_SAVED, listVersions, movedOnIn, openVersion, versionKeys, type DefinitionKind, type DefinitionSaved } from '../../api/definition-versions'
import {
  createExtension,
  deleteExtension,
  engineKeys,
  getRunUsed,
  listEngineAgents,
  listExtensions,
  listRunTraces,
  publishOperation,
  removeOperation,
  setExtensionEnabled,
  updateExtension,
  type ExtensionBundle,
  type ExtensionDraft,
  type ExtensionSummary,
} from '../../api/engine'
import { canvasContextFor } from '../../lib/procedure-drafts'
import type { CanvasContext } from '../../lib/procedure-canvas'
import { agentKeys, deleteAgent, listAgents, listDeletedAgents, listGrantableTools, restoreAgent, saveAgent, type Agent } from '../../api/agents'
import { useSocketEvent } from '../../../platform'
import { addMcpServer, captureMcpServer, getMcpCatalogue, mcpKeys, removeMcpServer, saveMcpServer, type McpServer, type McpServerChange } from '../../api/mcp'
import { egressKeys, listEgressGrants, revokeEgress } from '../../../infrastructure'
import {
  deleteEngineTool,
  engineToolKeys,
  listEngineTools,
  saveEngineTool,
  type EngineTool,
  type WorkspaceBuildFailure,
} from '../../api/engineTools'

import { errorMessage, everythingWrong } from '../../../../api/client'
import { useDebounce } from '../../../../shared/lib/use-debounce'
import { unreadOf } from '../../../../shared/lib/unread'

export { errorMessage }

const studioContextQuery = {
  queryKey: engineKeys.extensions(),
  queryFn: async (): Promise<CanvasContext> => canvasContextFor(await listExtensions()),
  staleTime: Infinity,
}

export function useStudioContextQuery() {
  return useQuery(studioContextQuery)
}

export function useExtensions() {
  return useQuery({ queryKey: [...engineKeys.extensions(), 'list'], queryFn: listExtensions })
}

export function useSwitchExtension(onRefused?: (message: string) => void) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => setExtensionEnabled(id, enabled),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: engineKeys.extensions() })
      void client.invalidateQueries({ queryKey: agentKeys.all })
      void client.invalidateQueries({ queryKey: engineKeys.agents() })
    },
    onError: (err) => onRefused?.(errorMessage(err)),
  })
}

function useExtensionChange<A>(change: (args: A) => Promise<ExtensionSummary[]>, onRefused?: (message: string) => void) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: change,
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: engineKeys.extensions() })
      void client.invalidateQueries({ queryKey: agentKeys.all })
      void client.invalidateQueries({ queryKey: engineKeys.agents() })
    },
    onError: (err) => onRefused?.(errorMessage(err)),
  })
}

export const useCreateExtension = (onRefused?: (message: string) => void) =>
  useExtensionChange((draft: ExtensionDraft) => createExtension(draft), onRefused)

export const useUpdateExtension = (onRefused?: (message: string) => void) =>
  useExtensionChange(({ id, bundle }: { id: string; bundle: ExtensionBundle }) => updateExtension(id, bundle), onRefused)

export const useDeleteExtension = (onRefused?: (message: string) => void) =>
  useExtensionChange((id: string) => deleteExtension(id), onRefused)

export const useRemoveOperation = (onRefused?: (message: string) => void) =>
  useExtensionChange(({ extension, name }: { extension: string; name: string }) => removeOperation(extension, name), onRefused)

export function usePublishOperation() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ extension, name, group }: { extension: string; name: string; group: GroupDefinition }) => publishOperation(extension, name, group),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: engineKeys.extensions() })
      void client.invalidateQueries({ queryKey: procedureKeys.all() })
    },
  })
}

export function useStudioContext(): CanvasContext {
  return useSuspenseQuery(studioContextQuery).data
}

export const CATEGORY_COLOURS: Record<NodeCategory, string> = {
  input: '#94a3b8',
  context: '#7dd3fc',
  model: '#c4b5fd',
  tools: '#fda4af',
  environment: '#86efac',
  memory: '#5eead4',
  control: '#fcd34d',
  safety: '#fb923c',
  host: '#a3e635',
  custom: '#f0abfc',
}

export const CATEGORY_TITLES: Record<NodeCategory, string> = {
  input: 'Input',
  context: 'Context',
  model: 'Model',
  tools: 'Tools',
  environment: 'Environment',
  memory: 'Memory',
  control: 'Control',
  safety: 'Safety',
  host: 'Platform',
  custom: 'Groups',
}

export const PLACEMENT_TITLES: Record<string, string> = {
  workflow: 'runs inside the workflow, with no side effects',
  orchestration: 'runs inside the workflow and can wait on tools, people or other agents',
  activity: 'runs as a Temporal activity on the engine worker',
  stream: 'runs on the backend so it can stream to the browser',
  sandbox: 'runs inside the sandbox',
}

export const NODE_DRAG_TYPE = 'application/x-koala-node'

export function useAgents() {
  return useQuery({ queryKey: agentKeys.all, queryFn: listAgents })
}

export function useEgressGrants(agent: string) {
  const qc = useQueryClient()
  const grants = useQuery({ queryKey: egressKeys.grants(agent), queryFn: () => listEgressGrants(agent), enabled: Boolean(agent) })
  const revoke = useMutation({ mutationFn: (id: string) => revokeEgress(id), onSuccess: () => { void qc.invalidateQueries({ queryKey: egressKeys.all }) } })
  return { grants: grants.data ?? [], unread: unreadOf({ 'hosts it may reach': grants }), revoke: (id: string) => revoke.mutate(id), busy: revoke.isPending }
}

export function useMcpCatalogue(options: { polling?: boolean } = {}) {
  return useQuery({
    queryKey: mcpKeys.catalogue(),
    queryFn: getMcpCatalogue,
    refetchInterval: (query) => (options.polling && query.state.data?.servers.some((server) => server.status.state === 'capturing') ? 4_000 : false),
  })
}

function useCatalogueChange<T>(change: (input: T) => Promise<unknown>, onDone?: (result: unknown) => void) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: change,
    onSuccess: (result) => {
      void qc.invalidateQueries({ queryKey: mcpKeys.all })
      void qc.invalidateQueries({ queryKey: agentKeys.all })
      onDone?.(result)
    },
  })
}

export const useAddMcpServer = (onAdded?: (server: McpServer) => void) =>
  useCatalogueChange(addMcpServer, (server) => onAdded?.(server as McpServer))

export const useSaveMcpServer = (id: string) =>
  useCatalogueChange((change: McpServerChange) => saveMcpServer(id, change))

export const useCaptureMcpServer = () =>
  useCatalogueChange(captureMcpServer)

export const useRemoveMcpServer = (onRemoved?: () => void) =>
  useCatalogueChange(removeMcpServer, () => onRemoved?.())

export function useGrantableTools() {
  return useQuery({ queryKey: agentKeys.tools, queryFn: listGrantableTools })
}

export function useEngineTools() {
  return useQuery({ queryKey: engineToolKeys.all, queryFn: listEngineTools })
}

export function useSaveEngineTool(onSaved?: (outcome: { rebuilding: string[]; failed: WorkspaceBuildFailure[] }) => void) {
  const client = useQueryClient()

  return useMutation({
    mutationFn: (tool: EngineTool) => saveEngineTool(tool),
    onSuccess: ({ rebuilding, failed }) => {
      void client.invalidateQueries({ queryKey: engineToolKeys.all })
      void client.invalidateQueries({ queryKey: agentKeys.all })
      onSaved?.({ rebuilding, failed })
    },
  })
}

export function useDeleteEngineTool(onDeleted?: () => void) {
  const client = useQueryClient()

  return useMutation({
    mutationFn: (name: string) => deleteEngineTool(name),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: engineToolKeys.all })
      void client.invalidateQueries({ queryKey: agentKeys.all })
      onDeleted?.()
    },
  })
}

export function useSaveAgent(onSaved?: (agent: Agent) => void) {
  const client = useQueryClient()

  return useMutation({
    mutationFn: (agent: Agent) => saveAgent(agent),
    onSuccess: (agent) => {
      client.setQueryData<Agent[]>(agentKeys.all, (held) => held && (held.some((one) => one.slug === agent.slug) ? held.map((one) => (one.slug === agent.slug ? agent : one)) : [...held, agent]))
      readAgain(client, 'agent', agent.slug)
      onSaved?.(agent)
    },
    onError: (error, agent) => { if (movedOnIn(error)) readAgain(client, 'agent', agent.slug) },
  })
}

function readAgain(client: QueryClient, kind: DefinitionKind, id: string): void {
  void client.invalidateQueries({ queryKey: versionKeys.of(kind, id) })
  const holding = kind === 'agent' ? [agentKeys.all] : [procedureKeys.list(), procedureKeys.one(id)]
  for (const queryKey of holding) void client.invalidateQueries({ queryKey })
}

export function useDefinitionSaves(): void {
  const client = useQueryClient()
  useSocketEvent<DefinitionSaved>(DEFINITION_SAVED, ({ kind, id }) => readAgain(client, kind, id))
}

export function useVersions(kind: DefinitionKind, id: string) {
  return useQuery({ queryKey: versionKeys.of(kind, id), queryFn: () => listVersions(kind, id) })
}

export function useOpenedVersion(kind: DefinitionKind, id: string, which: string) {
  return useQuery({ queryKey: versionKeys.one(kind, id, which), queryFn: () => openVersion(kind, id, which) })
}

export function useComparison(kind: DefinitionKind, id: string, before: string, after: string) {
  return useQuery({ queryKey: versionKeys.compared(kind, id, before, after), queryFn: () => compareVersions(kind, id, before, after) })
}

async function restored(kind: DefinitionKind, id: string, version: string, from: string | undefined): Promise<string> {
  if (kind === 'agent') {
    try {
      return (await restoreAgent(id, version, from)).version
    } catch (error) {
      throw new Error(everythingWrong(error).join('\n'), { cause: error })
    }
  }
  const outcome = await restoreProcedure(id, version, from)
  if (outcome.saved) return outcome.procedure.version
  throw new Error(outcome.movedOn?.error ?? outcome.problems.map((problem) => problem.message).join('\n'))
}

export function useRestoreVersion(kind: DefinitionKind, id: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ version, from }: { version: string; from: string | undefined }) => restored(kind, id, version, from),
    onSettled: () => readAgain(client, kind, id),
  })
}

export function useDeletedAgents() {
  return useQuery({ queryKey: agentKeys.deleted, queryFn: listDeletedAgents })
}

export function useDeleteAgent(onDeleted?: (slug: string) => void) {
  const client = useQueryClient()

  return useMutation({
    mutationFn: (slug: string) => deleteAgent(slug),
    onSuccess: (_, slug) => {
      readAgain(client, 'agent', slug)
      onDeleted?.(slug)
    },
  })
}

export function useProcedureList() {
  return useQuery({ queryKey: procedureKeys.list(), queryFn: listProcedures })
}

export function useProcedure(id: string) {
  return useQuery({ queryKey: procedureKeys.one(id), queryFn: () => getProcedure(id) })
}

export function useTrackRecords(id: string) {
  return useQuery({ queryKey: procedureKeys.trackRecord(id), queryFn: () => getTrackRecords(id) })
}

export function useSaveProcedure() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ procedure, from }: { procedure: Procedure; from?: string | undefined }) => saveProcedure(procedure, from),
    onSuccess: (outcome, { procedure }) => {
      if (outcome.saved) {
        client.setQueryData<OpenProcedure>(procedureKeys.one(outcome.procedure.id), { procedure: outcome.procedure, mine: true, contentName: outcome.contentName })
        void client.invalidateQueries({ queryKey: procedureKeys.list() })
        void client.invalidateQueries({ queryKey: versionKeys.of('procedure', outcome.procedure.id) })
      } else if (outcome.movedOn?.newest) {
        readAgain(client, 'procedure', procedure.id)
      }
    },
  })
}

export function useDeleteProcedure() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: deleteProcedure,
    onSuccess: (_result, id) => readAgain(client, 'procedure', id),
  })
}

export function useServerProblems(procedure: Procedure) {
  const settled = useDebounce(procedure, 700)
  const source = JSON.stringify(settled)
  const query = useQuery({
    queryKey: [...procedureKeys.all(), 'check', source],
    queryFn: () => checkProcedureOnServer(settled),
    placeholderData: keepPreviousData,
    staleTime: Infinity,
  })
  const current = settled === procedure && !query.isPlaceholderData
  return { problems: current ? query.data : undefined, checking: query.isFetching || settled !== procedure }
}

export function useEngineAgents() {
  return useQuery({ queryKey: engineKeys.agents(), queryFn: listEngineAgents })
}

export const LIVE_TRACES_MS = 3000

export function useRunTraces(runId: string | undefined, finished: boolean) {
  return useQuery({
    queryKey: engineKeys.traces(runId ?? ''),
    queryFn: () => listRunTraces(runId!),
    enabled: Boolean(runId),
    refetchInterval: finished ? false : LIVE_TRACES_MS,
  })
}

export function useRunUsed(runId: string | undefined, finished: boolean) {
  return useQuery({
    queryKey: engineKeys.used(runId ?? '', finished),
    queryFn: () => getRunUsed(runId!),
    enabled: Boolean(runId),
    placeholderData: (before, query) => (query?.queryKey[2] === runId ? before : undefined),
    refetchInterval: (query) => (finished || query.state.data ? false : LIVE_TRACES_MS),
  })
}
