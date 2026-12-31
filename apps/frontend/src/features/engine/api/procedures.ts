import type { Procedure, ProcedureProblem, TrackRecord } from '@koala/agent-engine/procedure'
import type { AxiosResponse } from 'axios'
import { api } from '../../../api/client'
import { apiPath } from '@koala/engine-core/url-path'
import { savedOver, type DeletedDefinition, type MovedOn } from './definition-versions'

export interface RequiredGrant {
  name: string
  kind: 'tool' | 'agent'
  node: string
  why: string
}

export interface ProcedureSummary {
  id: string
  version: string
  name: string
  describe: string
  mine: boolean
  ofBuiltIn: boolean
  requires: RequiredGrant[]
}

export interface UnreadableProcedure {
  id: string
  report: string
}

export const procedureKeys = {
  all: () => ['procedures'] as const,
  list: () => ['procedures', 'list'] as const,
  one: (id: string) => ['procedures', 'one', id] as const,
  trackRecord: (id: string) => ['procedures', 'track-record', id] as const,
}

export interface ListedProcedures {
  procedures: ProcedureSummary[]
  unreadable: UnreadableProcedure[]
  deleted: DeletedDefinition[]
}

export interface OpenProcedure {
  procedure: Procedure
  mine: boolean
  contentName: string
}

export async function listProcedures(): Promise<ListedProcedures> {
  const { data } = await api.get<ListedProcedures>('/procedures')
  return data
}

export async function getProcedure(id: string): Promise<OpenProcedure> {
  const { data } = await api.get<OpenProcedure>(apiPath`/procedures/${id}`)
  return data
}

export async function checkProcedureOnServer(procedure: Procedure): Promise<ProcedureProblem[]> {
  const { data } = await api.post<{ problems: ProcedureProblem[] }>('/procedures/check', procedure)
  return data.problems
}

export type SaveOutcome =
  | { saved: true; procedure: Procedure; contentName: string; problems: ProcedureProblem[]; unchanged?: boolean }
  | { saved: false; problems: ProcedureProblem[]; movedOn?: MovedOn }

interface SavedAnswer {
  procedure: Procedure
  contentName: string
  problems: ProcedureProblem[]
  unchanged?: boolean
}

const answered = { validateStatus: (status: number) => status < 300 || status === 400 || status === 409 }

function outcomeOf(response: AxiosResponse<SavedAnswer | MovedOn>): SaveOutcome {
  if (response.status === 409) return { saved: false, problems: [], movedOn: response.data as MovedOn }
  const { procedure, contentName, problems, unchanged } = response.data as SavedAnswer
  if (response.status === 400) return { saved: false, problems: problems ?? [] }
  return { saved: true, procedure, contentName, problems, ...(unchanged ? { unchanged } : {}) }
}

export async function saveProcedure(procedure: Procedure, from?: string): Promise<SaveOutcome> {
  return outcomeOf(await api.put<SavedAnswer | MovedOn>(apiPath`/procedures/${procedure.id}`, procedure, { ...answered, ...savedOver(from) }))
}

export async function restoreProcedure(id: string, version: string, from?: string): Promise<SaveOutcome> {
  return outcomeOf(await api.post<SavedAnswer | MovedOn>(apiPath`/procedures/${id}/versions/${version}/restore`, {}, { ...answered, ...savedOver(from) }))
}

export async function deleteProcedure(id: string): Promise<void> {
  await api.delete(apiPath`/procedures/${id}`)
}

export async function getTrackRecords(id: string): Promise<TrackRecord[]> {
  const { data } = await api.get<{ records: TrackRecord[] }>(apiPath`/procedures/${id}/track-record`)
  return data.records
}
