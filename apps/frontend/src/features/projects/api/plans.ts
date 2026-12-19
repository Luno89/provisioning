import type { PlanProposal } from '@koala/harness-types'
import { api } from '../../../api/client'
import { apiPath } from '@koala/engine-core/url-path'

export const planKeys = {
  all: ['plans'] as const,
  forConversation: (conversationId: string) => ['plans', conversationId] as const,
  forTree: (treeId: string) => ['plans', 'tree', treeId] as const,
}

export const listPlans = (conversationId: string): Promise<PlanProposal[]> =>
  api.get<PlanProposal[]>('/plans', { params: { conversationId } }).then((r) => r.data)

export const listTreePlans = (treeId: string): Promise<PlanProposal[]> =>
  api.get<PlanProposal[]>('/plans', { params: { treeId } }).then((r) => r.data)

export const approvePlan = (id: string): Promise<PlanProposal> =>
  api.post<PlanProposal>(apiPath`/plans/${id}/approve`).then((r) => r.data)

export const rejectPlan = (id: string, reason?: string): Promise<PlanProposal> =>
  api.post<PlanProposal>(apiPath`/plans/${id}/reject`, reason ? { reason } : {}).then((r) => r.data)
