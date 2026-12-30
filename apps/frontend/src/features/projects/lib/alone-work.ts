import type { PlanProposal } from '@koala/harness-types'
import type { DocumentAddress } from '../../engine'
import type { StateTone } from '../../../shared/components/State'
import type { TreeRunStatus } from '../api/grove'
import { isAwaitingReview, leafDocuments, type Leaf } from './leaf-types'

export const WITHOUT_A_PROJECT = 'Work without a project'

export type AloneState = 'beginning' | 'not-begun' | 'nothing' | 'waiting' | 'working' | 'done' | 'failed' | 'stopped' | 'idle'

export interface AloneStanding {
  state: AloneState
  text: string
  tone: StateTone
  planId?: string
}

const firstLine = (said: string): string => said.trim().split('\n')[0]!.trim()

const because = (text: string, why: string | undefined): string => (why?.trim() ? `${text}: ${firstLine(why)}` : text)

function beforeItsStories(plans: readonly Pick<PlanProposal, 'id' | 'status' | 'reason'>[]): AloneStanding {
  if (plans.some((plan) => plan.status === 'adopting' || plan.status === 'adopted')) return { state: 'beginning', text: 'Koala is beginning', tone: 'warn' }
  const failed = plans.find((plan) => plan.status === 'failed')
  if (failed) return { state: 'not-begun', text: because('Koala could not begin', failed.reason), tone: 'bad', planId: failed.id }
  return { state: 'nothing', text: 'Nothing is planned yet', tone: 'off' }
}

function notWorked(run: Exclude<TreeRunStatus, { state: 'running' }>): AloneStanding {
  switch (run.state) {
    case 'unavailable': return { state: 'idle', text: 'Not being worked: Temporal is not reachable', tone: 'bad' }
    case 'failed': return { state: 'idle', text: because('Not being worked', run.reason), tone: 'bad' }
    case 'finished': return run.result.outcome === 'stopped' ? { state: 'stopped', text: 'You stopped it', tone: 'off' } : { state: 'idle', text: 'Not being worked', tone: 'off' }
    case 'none': return { state: 'idle', text: 'Not being worked', tone: 'off' }
  }
}

export function aloneStanding({ plans, leaves, run, waiting }: {
  plans: readonly Pick<PlanProposal, 'id' | 'status' | 'reason'>[] | undefined
  leaves: readonly Leaf[]
  run: TreeRunStatus | undefined
  waiting: number
}): AloneStanding | undefined {
  const kept = leaves.filter((leaf) => leaf.status !== 'cancelled')
  if (kept.length > 0 && kept.every((leaf) => leaf.status === 'succeeded' && leaf.verified)) return { state: 'done', text: 'Done', tone: 'good' }
  if (leaves.length === 0) {
    if (!plans) return undefined
    const before = beforeItsStories(plans)
    return waiting > 0 && before.state === 'nothing' ? { state: 'waiting', text: 'Waiting for you', tone: 'warn' } : before
  }
  if (waiting > 0 || kept.some(isAwaitingReview)) return { state: 'waiting', text: 'Waiting for you', tone: 'warn' }
  if (kept.length === 0) return { state: 'stopped', text: 'You cancelled it', tone: 'off' }
  if (!run) return undefined
  if (run.state === 'running') return { state: 'working', text: kept.some((leaf) => leaf.status !== 'claimed') ? 'Koala is working on it' : 'Koala is checking its result', tone: 'warn' }
  const failed = kept.find((leaf) => leaf.status === 'failed')
  if (failed) return { state: 'failed', text: because('It failed', failed.attempts?.at(-1)?.error), tone: 'bad' }
  return notWorked(run)
}

export interface AloneResult {
  main?: DocumentAddress
  others: DocumentAddress[]
  findings?: string
  at: string
}

const plansOwn = (path: string): boolean => path === 'PLAN.md' || path.startsWith('leaves/')

export function aloneResult(leaves: readonly Leaf[], treeId: string): AloneResult | undefined {
  const finished = leaves
    .filter((leaf) => leaf.status === 'succeeded' && leaf.verified)
    .sort((a, b) => (b.claim?.at ?? b.updatedAt).localeCompare(a.claim?.at ?? a.updatedAt))
  const latest = finished[0]
  if (!latest) return undefined
  const documents = finished.flatMap((leaf) => leafDocuments(leaf, treeId)).filter((document) => !plansOwn(document.path))
  const main = documents.find((document) => document.path.endsWith('.md'))
  return {
    ...(main ? { main } : {}),
    others: documents.filter((document) => document !== main),
    ...(latest.findings ? { findings: latest.findings } : {}),
    at: latest.claim?.at ?? latest.updatedAt,
  }
}
