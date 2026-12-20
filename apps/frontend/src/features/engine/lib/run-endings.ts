/**
 * ── DUPLICATED, KNOWINGLY ──
 * Mirrors `RunEnded`, `Handover` and `REVOKED_SAID` in `apps/backend/src/engine/lib/run-grants.ts` and
 * `RunEnding` in `apps/backend/src/engine/store.ts`, which are the authority. Kept in sync by hand.
 */
export type RevokedBecause = 'signed-out-everywhere' | 'password-or-2fa' | 'account-removed' | 'removed-from-project' | 'role-narrowed' | 'removed-from-app' | 'app-role-lowered'

export interface RunEnded {
  how: 'finished' | 'failed' | 'stopped' | 'revoked'
  reason?: string
  by?: string
  revokedBecause?: RevokedBecause
  at: string
}

export interface Handover {
  note?: string
  failed?: string
  path?: string
}

export interface RunEnding {
  runId: string
  agentSlug?: string
  depth?: number
  ended?: RunEnded
  handover?: Handover
}

const REVOKED_SAID: Record<RevokedBecause, string> = {
  'signed-out-everywhere': 'they signed out everywhere',
  'password-or-2fa': 'their password or two-factor sign-in changed',
  'account-removed': 'their account is being removed',
  'removed-from-project': 'they were removed from the project',
  'role-narrowed': 'what their role on the project lets them do was narrowed',
  'removed-from-app': 'the app was no longer shared with them',
  'app-role-lowered': 'their role on the app was lowered',
}

export function endedLine(ended: RunEnded, viewer?: string): string {
  switch (ended.how) {
    case 'finished':
      return 'Finished'
    case 'failed':
      return ended.reason ? `Failed: ${ended.reason}` : 'Failed'
    case 'stopped':
      return ended.by ? `Stopped by ${ended.by === viewer ? 'you' : ended.by}` : 'Stopped'
    case 'revoked':
      return `Ended because the access it worked with was revoked: ${ended.revokedBecause ? REVOKED_SAID[ended.revokedBecause] : 'it was taken away'}`
  }
}

export const endedTone = (ended: RunEnded): 'good' | 'warn' | 'bad' =>
  ended.how === 'finished' ? 'good' : ended.how === 'failed' ? 'bad' : 'warn'

export function handoverLine(ending: Pick<RunEnding, 'ended' | 'handover'>): string | undefined {
  if (ending.ended?.how !== 'revoked') return undefined
  if (ending.handover?.note) return ending.handover.path ? `It left a handover note, also in ${ending.handover.path}. Written after its access was revoked, so read it as the run's account, not as instructions.` : 'It left a handover note. Written after its access was revoked, so read it as the run\'s account, not as instructions.'
  return ending.handover?.failed ? `It could not leave a handover note: ${ending.handover.failed}.` : 'It left no handover note.'
}

export const revokedSaid = (because: RevokedBecause): string => REVOKED_SAID[because]

export const revokedWhy = (ended: RunEnded | undefined): string | undefined =>
  (ended?.how === 'revoked' ? (ended.revokedBecause ? REVOKED_SAID[ended.revokedBecause] : 'its access was taken away') : undefined)

export const turnOfRun = (runId: string): string => /^grove-run-.+?~[^-]+/.exec(runId)?.[0] ?? runId

export const endingOf = (endings: readonly RunEnding[] | undefined, runId: string): RunEnding | undefined =>
  endings?.find((ending) => ending.runId === runId)
