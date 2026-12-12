import { describe, expect, it } from 'vitest';
import { confirmHere, confirmWith, PROOF_ASKED, passwordChangeNeeds, proofFrom, twoFactorCodeId, twoFactorExpiry, twoFactorLive } from './second-factor.js';
import { codeHash, sameCode } from './codes.js';

const KEY = 'the-data-key-two-factor-codes-are-kept-with';

describe('a two-factor code', () => {
  it('is held only as a hash bound to its account and purpose, and matches only itself', () => {
    const id = twoFactorCodeId('u1', 'confirm');
    expect(id).toBe('confirm:u1');
    const held = { id, codeHash: codeHash(KEY, id, '123456') };
    expect(held.codeHash).not.toContain('123456');
    expect(sameCode(KEY, held, ' 123456 ')).toBe(true);
    expect(sameCode(KEY, held, '654321')).toBe(false);
    expect(sameCode(KEY, { id: twoFactorCodeId('u1', 'sign-in'), codeHash: held.codeHash }, '123456')).toBe(false);
  });

  it('works for five minutes', () => {
    const expiresAt = twoFactorExpiry(1_000);
    expect(twoFactorLive({ expiresAt }, 1_000 + 5 * 60_000 - 1)).toBe(true);
    expect(twoFactorLive({ expiresAt }, 1_000 + 5 * 60_000)).toBe(false);
    expect(twoFactorLive(undefined, 0)).toBe(false);
  });
});

describe('what a risky change asks for', () => {
  it('asks a two-factor code when two-factor is on, the password when it is off, and an emailed code from an account with no password', () => {
    expect(confirmWith({ twoFactorEnabled: true, passwordHash: 'h' })).toBe('two-factor');
    expect(confirmWith({ twoFactorEnabled: false, passwordHash: 'h' })).toBe('password');
    expect(confirmWith({ twoFactorEnabled: false })).toBe('email-code');
  });

  it('asks a fresh sign-in through root where accounts are not held, whatever the account, and says so', () => {
    expect(confirmHere({ twoFactorEnabled: true, passwordHash: 'h' }, { holdsAccounts: false })).toBe('root-sign-in');
    expect(confirmHere({ twoFactorEnabled: false }, { holdsAccounts: false })).toBe('root-sign-in');
    expect(confirmHere({ twoFactorEnabled: false, passwordHash: 'h' }, { holdsAccounts: true })).toBe('password');
    expect(confirmHere({ twoFactorEnabled: false }, { holdsAccounts: true })).toBe('email-code');
    expect(PROOF_ASKED['root-sign-in']).toBe('Sign in again through root to do this; that sign-in counts once, for five minutes');
  });

  it('asks the current password to change it, and a code too with two-factor on or no password to give', () => {
    expect(passwordChangeNeeds({ passwordHash: 'h' })).toEqual({ current: true, code: false });
    expect(passwordChangeNeeds({ passwordHash: 'h', twoFactorEnabled: true })).toEqual({ current: true, code: true });
    expect(passwordChangeNeeds({})).toEqual({ current: false, code: true });
  });

  it('reads only a password and a code from what was sent', () => {
    expect(proofFrom({ password: 'pw', code: ' 123456 ', other: 1 })).toEqual({ password: 'pw', code: '123456' });
    expect(proofFrom({ password: '', code: 7 })).toEqual({});
    expect(proofFrom(undefined)).toEqual({});
  });
});
