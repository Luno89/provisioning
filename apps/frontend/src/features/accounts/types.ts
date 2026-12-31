/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `RemovalWorkflowState`, `PersonEntry`, `PersonInstance` and `removalProgress`'s answer in apps/backend/src/accounts/services/AccountRemovalService.ts,
 * the removal's answer `{ state, progress }` in apps/backend/src/accounts/routes/account.ts,
 * `InviteMetadata` in apps/backend/src/platform/lib/types.ts,
 * `RemovalStep` in apps/backend/src/accounts/lib/account-removal.ts,
 * `SessionListed` in apps/backend/src/platform/lib/browser-session.ts.
 */
import type { DeletionProgress } from '../projects'

export type RemovalStep = 'workflows' | 'projects' | 'apps' | 'workspaces' | 'secrets' | 'mesh' | 'repositories' | 'records' | 'instance' | 'koala' | 'machines'

export type RemovalState =
  | { state: 'running'; done: RemovalStep[] }
  | { state: 'failed'; reason: string }
  | { state: 'finished' }
  | { state: 'none' }

export interface PersonInstance {
  name?: string
  status: 'waiting' | 'joined' | 'installing' | 'ready' | 'failed'
  detail?: string
  url: string
  version?: string
  versionWithdrawn?: boolean
  heldByData?: { version: string; needs: number }
  autoUpdates?: boolean
  unreachableSince?: string
  signOutsUndelivered?: { since: string; why: string }
}

export interface PersonEntry {
  id: string
  email: string
  operator: boolean
  createdAt: string
  instance?: PersonInstance
  removal?: {
    startedAt: string
    requestedBy: string
    state: RemovalState
    steps?: RemovalStep[]
    koala?: DeletionProgress
    koalaAway?: { machine?: string; since?: string }
    machinesAway?: { machine: string; since: string }[]
  }
}

export interface Invite {
  id: string
  createdBy: string
  createdAt: string
  expiresAt?: string
  expired: boolean
  usedBy?: string
  usedAt?: string
}

export interface ProjectInvitePerson {
  id: string
  email: string
  made: number
  own?: number
}

export interface ProjectInviteLimits {
  accounts: number
  perHour: number
  people: ProjectInvitePerson[]
}

export interface MintedInvite extends Invite {
  code: string
}

export type PersonRemoval = NonNullable<PersonEntry['removal']>

export interface RemovalStarted {
  state: RemovalState
  progress: string
}

export type MyRemovalProgress = { removal: PersonRemoval; progress: string } | { removed: true }

export interface RemovalPreview {
  email: string
  blockers: string[]
  instance?: PersonInstance
  deletedProjects?: number
}

export interface RemovalRefusal {
  error: string
  blockers?: string[]
}

export interface Proof {
  password?: string
  code?: string
}

export interface PasswordReset {
  reset: string
  devCode?: string
}

export interface TwoFactorChange {
  enabled: boolean
  phone?: string
  preferredMethod?: 'email' | 'sms'
}

export interface TwoFactorSaved {
  twoFactorEnabled: boolean
  twoFactorPhone?: string
  twoFactorPreferredMethod?: 'email' | 'sms'
  confirmWith: 'two-factor' | 'password' | 'email-code'
}

export interface SessionListed {
  current: boolean
  address: string | null
  device: string | null
  signedInAt: number | null
}

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `SecurityEventView` in apps/backend/src/accounts/lib/security-events.ts and `SecurityEventsShown` in
 * apps/backend/src/accounts/services/SecurityEvents.ts; api.integration.test.ts holds them equal.
 */
export interface SecurityEventView {
  id: string
  kind: 'signed-in' | 'password-changed' | 'password-reset-asked' | 'password-reset' | 'password-locked' | 'codes-locked'
    | 'two-factor-on' | 'two-factor-off' | 'two-factor-changed' | 'provider-linked' | 'provider-unlinked' | 'email-changed'
    | 'machine-joined' | 'machine-removed'
  at: string
  said: string
  address?: string
  device?: string
  place?: string
  by?: 'operator'
  cli?: 'signed-in' | 'ended'
}

export interface SecurityEventsShown {
  events: SecurityEventView[]
  older?: string
}

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `Invitation` and `Joined` in apps/backend/src/accounts/services/People.ts, `SharedThing` in
 * apps/backend/src/platform/lib/types.ts, and the `projects` and `apps` that GET /api/people/projects answers in
 * apps/backend/src/accounts/routes/people.ts; join.integration.test.ts holds them equal.
 */
export type Invitation = ({ projectName: string } | { appName: string }) & {
  inviterEmail: string
  email: string
  state: 'open' | 'used' | 'expired' | 'withdrawn' | 'hub'
}

export type Joined =
  | { instanceId: string; projectId: string; projectName: string }
  | { instanceId: string; app: string; appName: string; address?: string }

export interface SharedThing {
  kind: 'project' | 'app'
  id: string
}

export type KoalaStanding = ({ open: true } | { open: false; offlineSince?: string }) & { koalaAddress?: string }

export type ProjectOn = { instanceId: string; projectId: string; name: string; ownerEmail: string } & KoalaStanding

export type AppOn = { instanceId: string; app: string; name: string; address?: string | undefined; ownerEmail: string; projectId?: string | undefined } & KoalaStanding

export interface SharedWithYou {
  projects: ProjectOn[]
  apps: AppOn[]
}
