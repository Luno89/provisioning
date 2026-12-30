import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { DependencyWait } from '../apps'
import { machineChoice } from '@koala/agent-engine/procedure'
import { MACHINE_JOINS_CHANGED, type MachineJoinView } from '@koala/engine-core/machine-join'
import { KOALA_INSTALL_CHANGED, type KoalaInstallView } from '@koala/engine-core/koala-install'
import type { AgentSignInMethod, MachineAgent, MachineAgentState, ManualMachineAgent } from '@koala/engine-core/external-agent'
import {
  MACHINE_MODELS_CHANGED,
  type DownloadedModel,
  type MachineDownloadedModel,
  type MachineModelsList,
  type ModelUsage,
} from '@koala/engine-core/downloaded-models'
import { api } from '../../api/client'
import { apiPath } from '@koala/engine-core/url-path'
import { machineChoiceLabel } from './lib/machine-rows'
import type { ReportedGpus } from '../../shared/lib/gpu-lines'
import { heardChange, useSocketEvent } from '../platform'
import { unreadOf } from '../../shared/lib/unread'

export type {
  AgentSignInMethod,
  DownloadedModel,
  KoalaInstallView,
  MachineAgent,
  MachineAgentState,
  MachineDownloadedModel,
  MachineJoinView,
  MachineModelsList,
  ManualMachineAgent,
  ModelUsage,
}

export const localAgentKeys = {
  list: () => ['local-agent-devices'] as const,
  mine: () => ['my-machines'] as const,
  removal: (id: string) => ['local-agent-removal', id] as const,
  modelsAll: () => ['local-agent-models'] as const,
  models: (id: string) => ['local-agent-models', id] as const,
}

export type AgentUpdateState = 'current' | 'behind' | 'waiting' | 'updating' | 'failed' | 'not-a-service' | 'too-old'

export interface AgentUpdateView {
  state: AgentUpdateState
  current: string
  running?: string
  reason?: string
  busyWith?: string[]
  at?: string
}

export interface LocalAgentDevice {
  id: string
  name: string
  rootDir: string
  os?: string
  createdAt: string
  lastSeenAt?: string
  online: boolean
  connectedAt?: string
  agents: MachineAgent[]
  agentsAt?: string
  agentsNotSetUp?: string
  agentsConfined?: boolean
  agentsRefused?: string
  agentsReach?: { hidden: string[]; writable: string[] }
  hiddenFolders: string[]
  manualAgents:ManualMachineAgent[]
  agentSignIns: Record<string, string>
  agentUpdate?: AgentUpdateView
  gpus?: NonNullable<ReportedGpus['gpus']>
  gpuProblems?: string[]
  gpusWithoutDriver?: NonNullable<ReportedGpus['gpusWithoutDriver']>
}

export interface MachineJoinCode {
  code: string
  command: string
  expiresAt: string
}

export interface AdapterInstall {
  ok: boolean
  output: string
}

export const listLocalAgentDevices = (): Promise<LocalAgentDevice[]> =>
  api.get<LocalAgentDevice[]>('/mesh/local-agents').then((r) => r.data)

export const createMachineJoinCode = (): Promise<MachineJoinCode> =>
  api.post<MachineJoinCode>('/mesh/local-agents/join-code', {}).then((r) => r.data)

export const setMachineAgents = (id: string, agents: ManualMachineAgent[]): Promise<LocalAgentDevice> =>
  api.put<LocalAgentDevice>(apiPath`/mesh/local-agents/${id}/agents`, { agents }).then((r) => r.data)

export const setHiddenFolders = (id: string, folders: string[]): Promise<LocalAgentDevice> =>
  api.put<LocalAgentDevice>(apiPath`/mesh/local-agents/${id}/hidden-folders`, { folders }).then((r) => r.data)

export const setMachineAgentSignIn =(id: string, agentId: string, method: string): Promise<LocalAgentDevice> =>
  api.put<LocalAgentDevice>(apiPath`/mesh/local-agents/${id}/agents/${agentId}/sign-in`, { method }).then((r) => r.data)

export const installMachineAdapter = (id: string, agentId: string): Promise<AdapterInstall> =>
  api.post<AdapterInstall>(apiPath`/mesh/local-agents/${id}/agents/${agentId}/install`, {}).then((r) => r.data)

export const getMachineRemoval = (id: string): Promise<{ projects: { id: string; name: string }[] }> =>
  api.get<{ projects: { id: string; name: string }[] }>(apiPath`/mesh/local-agents/${id}/removal`).then((r) => r.data)

export const deleteLocalAgentDevice = (id: string) =>
  api.delete<unknown>(apiPath`/mesh/local-agents/${id}`).then((r) => r.data)

export const listMachineModels = (id: string): Promise<MachineModelsList> =>
  api.get<MachineModelsList>(apiPath`/mesh/local-agents/${id}/models`).then((r) => r.data)

export const removeMachineModel = (id: string, cache: string, folder: string): Promise<{ removed: true }> =>
  api.delete<{ removed: true }>(apiPath`/mesh/local-agents/${id}/models/${cache}/${folder}`).then((r) => r.data)

export function useMachineModelsLive(): void {
  const queries = useQueryClient()
  useSocketEvent<{ deviceId?: string }>(MACHINE_MODELS_CHANGED, (data) => {
    const queryKey = data?.deviceId ? localAgentKeys.models(data.deviceId) : localAgentKeys.modelsAll()
    void heardChange(queries, { queryKey })
  })
}

export function useLocalAgentDevices(enabled = true) {
  return useQuery({ queryKey: localAgentKeys.list(), queryFn: listLocalAgentDevices, enabled })
}

export function useMachineChoiceLabel(id: string | null | undefined) {
  const asked = Boolean(machineChoice(id))
  const read = useLocalAgentDevices(asked)
  return { label: read.data ? machineChoiceLabel(id, read.data) : undefined, unread: asked ? unreadOf({ machines: read }) : undefined }
}

export function useMachineChoiceLabels(ids: readonly string[]) {
  const asked = ids.some((id) => machineChoice(id))
  const read = useLocalAgentDevices(asked)
  return { labelOf: (id: string) => (read.data && machineChoice(id) ? machineChoiceLabel(id, read.data) : undefined), unread: asked ? unreadOf({ machines: read }) : undefined }
}

export interface AccountMachine {
  id: string
  name: string
  rootDir: string
  os?: string
  meshIp?: string
  meshRefusal?: { reason: string; at: string }
  createdAt: string
  lastSeenAt?: string
  online: boolean
  koalaWanted: boolean
  koalaWaiting?: DependencyWait
  holdsKoala: boolean
  koalaRefused?: { reason: string; at: string }
  keyReplacement?: { reason: string; failedAt: string; stopsAt: string }
}

export interface MyMachinesView {
  machines: AccountMachine[]
  joins: MachineJoinView[]
  koala: { machineId?: string; status?: string; install?: KoalaInstallView } | null
}

export const listMyMachines = (): Promise<MyMachinesView> =>
  api.get<MyMachinesView>('/my-machines').then((r) => r.data)

export const createMyJoinCode = (koalaName?: string): Promise<MachineJoinCode> =>
  api.post<MachineJoinCode>('/my-machines/join-code', koalaName ? { koalaName } : {}).then((r) => r.data)

export const putKoalaOn = (machineId: string, name: string): Promise<{ placing: boolean }> =>
  api.post<{ placing: boolean }>(apiPath`/my-machines/${machineId}/koala`, { name }).then((r) => r.data)

export const dismissMachineJoin = (id: string): Promise<{ dismissed: true }> =>
  api.delete<{ dismissed: true }>(apiPath`/my-machines/joins/${id}`).then((r) => r.data)

export function useMyMachinesLive(): void {
  const queries = useQueryClient()
  const changed = () => { void heardChange(queries, { queryKey: localAgentKeys.mine() }) }
  useSocketEvent(MACHINE_JOINS_CHANGED, changed)
  useSocketEvent(KOALA_INSTALL_CHANGED, changed)
}

export function useDismissMachineJoin() {
  const queries = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => dismissMachineJoin(id),
    onSuccess: () => queries.invalidateQueries({ queryKey: localAgentKeys.mine() }),
  })
}

export function useMyMachines() {
  return useQuery({ queryKey: localAgentKeys.mine(), queryFn: listMyMachines })
}

export function useCreateMyJoinCode() {
  return useMutation({ mutationFn: (koalaName?: string) => createMyJoinCode(koalaName) })
}

export function usePutKoalaOn() {
  const queries = useQueryClient()
  return useMutation({
    mutationFn: ({ machineId, name }: { machineId: string; name: string }) => putKoalaOn(machineId, name),
    onSuccess: () => queries.invalidateQueries({ queryKey: localAgentKeys.mine() }),
  })
}
