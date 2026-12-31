import { describe, expect, it } from 'vitest';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { CliBearers } from './CliBearers.js';
import type { CheckedCliToken } from './RootSignIn.js';

const CHECKED: CheckedCliToken = { tokenId: 'token-1', personId: 'ann', email: 'ann@example.com', claims: [{ role: 'person' }, { role: 'instance-owner' }], issuedAtMs: 5_000, endsAtMs: 305_000 };

const bearers = (checked: CheckedCliToken | string, revokedAt = 0) => {
  const { accounts } = memoryDatabase();
  return new CliBearers({ tokens: { checkCliToken: async () => checked }, accounts, revocations: { userRevokedAt: async () => revokedAt }, ownerId: 'ann' });
};

describe('the CLI\'s token at a Koala', () => {
  it('signs its person in, and says which token it is, since when and until when, so a live connection ends with it', async () => {
    expect(await bearers(CHECKED).signIn('t')).toMatchObject({
      user: { id: 'ann', email: 'ann@example.com' }, principal: { id: 'ann', claims: CHECKED.claims }, live: { id: 'token-1', at: 5_000, until: 305_000 },
    });
  });

  it('is refused when root did not sign it, when it is older than the person\'s sign-out, and for someone not on this Koala', async () => {
    expect(await bearers('the CLI\'s token could not be checked').signIn('t')).toEqual({ refused: 'the CLI\'s token could not be checked' });
    expect(await bearers(CHECKED, 5_000).signIn('t')).toEqual({ refused: 'This token was issued before your sessions were revoked.' });
    expect(await bearers({ ...CHECKED, personId: 'eve', claims: [{ role: 'person' }] }).signIn('t')).toEqual({ refused: expect.any(String) as string });
  });
});
