import { describe, expect, expectTypeOf, it, vi } from 'vitest'
import { getUnsentSecurityMail, type UnrecordedEvent, type UnsentMail } from './security-mail'
import { startBackend, type Site } from '../../../test/backend/site'
import { followedTemporal, mountAccounts } from '../../../test/backend/accounts'
import type { Wire } from '../../../test/backend/wire'
import type { UnrecordedEvent as BackendUnrecordedEvent } from '../../../../../backend/src/accounts/services/SecurityHappenings'
import type { UnsentMail as BackendUnsentMail } from '../../../../../backend/src/accounts/services/SecurityMailer'

expectTypeOf<Wire<BackendUnsentMail>>().toEqualTypeOf<UnsentMail>()
expectTypeOf<Wire<BackendUnrecordedEvent>>().toEqualTypeOf<UnrecordedEvent>()

let happenings!: Site['happenings']
const backend = await startBackend((site) => {
  happenings = site.happenings
  mountAccounts(site, followedTemporal())
})

describe('the security emails root could not send, combined', () => {
  it('lists one that failed with why, not one still waiting its first try, and only for the operator', async () => {
    const owner = await backend.signIn()
    const AT = '2026-12-29T14:03:00.000Z'
    const event = { id: 'e1', ownerId: owner.id, kind: 'password-changed' as const, at: AT }
    for (const id of ['failed', 'waiting']) await backend.db.accounts.queueSecurityMail({ id, ownerId: owner.id, to: 'owner@koala.test', event, attempts: 0, expiresAt: new Date(Date.now() + 60 * 60 * 1000) })
    await backend.db.accounts.securityMailTried('failed', { at: AT, error: 'connect ECONNREFUSED' })
    const unsent = [{ id: 'failed', to: 'owner@koala.test', subject: 'Your Koala password was changed', at: AT, attempts: 1, lastTriedAt: AT, why: 'connect ECONNREFUSED', trying: true }]
    expect(await getUnsentSecurityMail()).toEqual({ unsent, unrecorded: [] })
    vi.spyOn(backend.db.accounts, 'addSecurityEvent').mockRejectedValueOnce(new Error('the store refused the write'))
    await happenings.happened({ ownerId: owner.id, kind: 'password-locked' })
    expect(await getUnsentSecurityMail()).toEqual({ unsent, unrecorded: [{
      id: expect.any(String) as unknown, person: 'owner@koala.test', subject: 'Your Koala account is locked to other browsers', at: expect.any(String) as unknown,
      attempts: 1, lastTriedAt: expect.any(String) as unknown, why: 'the store refused the write', alreadyMailed: false,
    }] })
    await backend.signInAnother('member@koala.test')
    await expect(getUnsentSecurityMail()).rejects.toMatchObject({ response: { status: 403 } })
  })
})
