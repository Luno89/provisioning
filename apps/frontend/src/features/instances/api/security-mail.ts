import { api } from '../../../api/client'

/**
 * ── DUPLICATED, KNOWINGLY ── `UnsentMail` in apps/backend/src/accounts/services/SecurityMailer.ts is the authority, which
 * GET /api/admin/security-mail answers; security-mail.integration.test.ts holds them equal.
 */
export interface UnsentMail {
  id: string
  to: string
  subject: string
  at: string
  attempts: number
  lastTriedAt?: string
  why: string
  trying: boolean
}

/**
 * ── DUPLICATED, KNOWINGLY ── `UnrecordedEvent` in apps/backend/src/accounts/services/SecurityHappenings.ts is the authority,
 * which GET /api/admin/security-mail answers; security-mail.integration.test.ts holds them equal.
 */
export interface UnrecordedEvent {
  id: string
  person: string
  subject: string
  at: string
  attempts: number
  lastTriedAt: string
  why: string
  alreadyMailed: boolean
  lostOnRestart?: string
}

export interface UntoldSecurity {
  unsent: UnsentMail[]
  unrecorded: UnrecordedEvent[]
}

export const securityMailKeys = {
  unsent: () => ['admin', 'security-mail'] as const,
}

export const getUnsentSecurityMail = (): Promise<UntoldSecurity> =>
  api.get<UntoldSecurity>('/admin/security-mail').then((r) => r.data)
