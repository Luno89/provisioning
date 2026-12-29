import { describe, expect, expectTypeOf, it } from 'vitest'
import { getUnsentSecurityMail, type UnsentMail } from './security-mail'
import { startBackend } from '../../../test/backend/site'
import { followedTemporal, mountAccounts } from '../../../test/backend/accounts'
import type { Wire } from '../../../test/backend/wire'
import type { UnsentMail as BackendUnsentMail } from '../../../../../backend/src/accounts/services/SecurityMailer'

expectTypeOf<Wire<BackendUnsentMail>>().toEqualTypeOf<UnsentMail>()

const backend = await startBackend((site) => mountAccounts(site, followedTemporal()))

describe('the security emails root could not send, combined', () => {
  it('lists one that failed with why, not one still waiting its first try, and only for the operator', async () => {
    const owner = await backend.signIn()
    const AT = '2026-12-29T14:03:00.000Z'
    const event = { id: 'e1', ownerId: owner.id, kind: 'password-changed' as const, at: AT }
    for (const id of ['failed', 'waiting']) await backend.db.accounts.queueSecurityMail({ id, ownerId: owner.id, to: 'owner@koala.test', event, attempts: 0, expiresAt: new Date(Date.now() + 60 * 60 * 1000) })
    await backend.db.accounts.securityMailTried('failed', { at: AT, error: 'connect ECONNREFUSED' })
    expect(await getUnsentSecurityMail()).toEqual([{ id: 'failed', to: 'owner@koala.test', subject: 'Your Koala password was changed', at: AT, attempts: 1, lastTriedAt: AT, why: 'connect ECONNREFUSED', trying: true }])
    await backend.signInAnother('member@koala.test')
    await expect(getUnsentSecurityMail()).rejects.toMatchObject({ response: { status: 403 } })
  })
})
