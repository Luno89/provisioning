import { api } from '../../../api/client'
import type { SignalView } from '../../engine'
import type { AppLogoutWaiting, BrokenWorkload, DependencyDown, EgressBehind, MemoryKeepingDown, RunningItem, UnreadCluster, WithdrawnBinding, WorkFailure } from '../../infrastructure'
import type { Overview } from '../../monitoring'
import type { LastSaid } from '../../projects'

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `HomeOpens`, `ApprovalWaiting`, `StoryToReview`, `ReleaseWaiting`, `HomeLine`, `HomeUnread`, `NeedsYou`, `HomeView` and
 * `HOME_CHANGED` in apps/backend/src/home/lib/needs-you.ts, `NamedMessage` in apps/backend/src/projects/lib/talk.ts, and
 * `WaitingDesign` in apps/backend/src/projects/services/DesignService.ts.
 * `api/home.integration.test.ts` holds the two equal.
 */
export type HomeOpens =
  | { kind: 'chat'; id: string }
  | { kind: 'plan'; id: string }
  | { kind: 'story'; treeId: string; branchId: string; leafId: string }
  | { kind: 'project'; id: string; tab?: 'releases' }
  | { kind: 'room'; projectId: string; room: string }
  | { kind: 'app'; id: string; tab?: 'people' }
  | { kind: 'machine'; id: string; tab: 'details' }
  | { kind: 'settings'; section: 'koala' }
  | { kind: 'agents' }
  | { kind: 'activity' }

export interface ApprovalWaiting {
  id: string
  command: string
  createdAt: string
  leafId: string
  projectId?: string
}

export interface StoryToReview {
  leafId: string
  title: string
  branchId: string
  treeId: string
  plan: string
  claimedAt: string
}

export interface ReleaseWaiting {
  id: string
  projectId: string
  project: string
  commit: string
  since: string
}

export interface WaitingDesign {
  designId: string
  title: string
  projectId: string
  project: string
  room?: string
  roomTitle: string
  since: string
}

export interface NamedMessage extends LastSaid {
  conversationId: string
  messageId: string
  projectId: string
  project: string
  room: string
  title: string
}

export type HomeLine ={ id: string; opens?: HomeOpens } & (
  | { kind: 'approval'; approval: ApprovalWaiting }
  | { kind: 'waiting'; item: RunningItem }
  | { kind: 'review'; story: StoryToReview }
  | { kind: 'release'; release: ReleaseWaiting }
  | { kind: 'design'; design: WaitingDesign }
  | { kind: 'named'; message: NamedMessage }
  | { kind: 'dependency'; downs: DependencyDown[] }
  | { kind: 'egress'; behind: EgressBehind }
  | { kind: 'memory-keeping'; down: MemoryKeepingDown }
  | { kind: 'app-logout'; logout: AppLogoutWaiting }
  | { kind: 'withdrawn'; bound: WithdrawnBinding }
  | { kind: 'signal'; signal: SignalView }
  | { kind: 'cluster-unread'; cluster: UnreadCluster }
  | { kind: 'health'; item: Overview['attention'][number] }
  | { kind: 'workload'; workload: BrokenWorkload }
  | { kind: 'failure'; failure: WorkFailure }
  | { kind: 'alert'; alert: Overview['firing'][number] }
)

export interface HomeUnread {
  what: string
  why: string
}

export interface NeedsYou {
  count: number
  lines: HomeLine[]
  unread: HomeUnread[]
}

export interface HomeView {
  needsYou: NeedsYou
  checkedAt: string
}

export const HOME_CHANGED = 'home-changed'

export const homeKeys = {
  view: () => ['home'] as const,
}

export const getHome = (): Promise<HomeView> => api.get<HomeView>('/home').then((r) => r.data)
