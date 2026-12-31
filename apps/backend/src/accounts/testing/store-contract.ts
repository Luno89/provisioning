import { describe, expect, it } from 'vitest';
import type { InviteMetadata, UserMetadata } from '../../platform/index.js';
import { inviteCodeHash } from '../../platform/lib/invite-codes.js';
import { RESET_CODES_SENT, type PasswordReset } from '../lib/password-reset.js';
import { SIGN_UP_CODES_SENT, type PendingSignUp } from '../lib/sign-up.js';
import type { TwoFactorCode } from '../lib/second-factor.js';
import type { RememberedBrowser } from '../lib/remembered-browsers.js';
import type { SecurityEvent, SecurityMail } from '../lib/security-events.js';
import type { AccountsStore, EventsPage } from '../store.js';
import type { ProjectMemberBefore } from '../lib/shares.js';

const person = (id: string, email = `${id}@example.com`): UserMetadata => ({ id, email, twoFactorEnabled: false, emailVerified: true, createdAt: '2026-10-01T00:00:00.000Z' });
const loose = (user: UserMetadata, fields: Record<string, unknown>): UserMetadata => ({ ...user, ...fields }) as UserMetadata;
const loosely = (held: InviteMetadata, fields: Record<string, unknown>): InviteMetadata => ({ ...held, ...fields }) as InviteMetadata;
const invite = (id: string, code: string, extra: Partial<InviteMetadata> = {}): InviteMetadata => ({ id, codeHash: inviteCodeHash(code), createdBy: 'owner-1', createdAt: '2026-10-01T00:00:00.000Z', ...extra });
const later = (minutes: number): Date => new Date(Date.UTC(2030, 0, 1, 0, minutes));
const nothingRelated = { watermarkKeys: [], projectIds: [] };

const signUp = (id: string): PendingSignUp => ({ id, email: `${id}@example.com`, passwordHash: 'p', inviteHash: 'i', codeHash: 'c1', wrong: 0, sent: 1, expiresAt: later(0) });
const reset = (id: string): PasswordReset => ({ id, ownerId: 'owner-1', email: 'owner@example.com', codeHash: 'c1', wrong: 0, sent: 1, expiresAt: later(0) });
const twoFactor = (id: string, ownerId = 'owner-1'): TwoFactorCode => ({ id, ownerId, codeHash: 'h1', expiresAt: later(5) });
const browser = (id: string, ownerId: string): RememberedBrowser => ({ id, ownerId, account: `${ownerId}@example.com`, expiresAt: later(5) });
const happened = (id: string, ownerId: string, minute: number, extra: Partial<SecurityEvent> = {}): SecurityEvent => ({ id, ownerId, kind: 'signed-in', at: new Date(Date.UTC(2026, 11, 29, 14, minute)).toISOString(), ...extra });
const waitingMail = (id: string, minute: number): SecurityMail => ({ id, ownerId: 'ann', to: 'ann@example.com', event: happened(id, 'ann', minute), attempts: 0, expiresAt: later(5) });

interface CodeKind<T extends { id: string; wrong: number; sent: number; codeHash: string; expiresAt: Date }> {
  noun: string;
  most: number;
  make: (id: string) => T;
  save: (store: AccountsStore, row: T) => Promise<void>;
  get: (store: AccountsStore, id: string) => Promise<T | undefined>;
  wrong: (store: AccountsStore, id: string) => Promise<number>;
  resend: (store: AccountsStore, id: string, codeHash: string, expiresAt: Date) => Promise<boolean>;
  remove: (store: AccountsStore, id: string) => Promise<boolean>;
}

function emailedCodeContract<T extends { id: string; wrong: number; sent: number; codeHash: string; expiresAt: Date }>(kind: CodeKind<T>, make: () => Promise<AccountsStore>): void {
  describe(kind.noun, () => {
    it('keeps what was saved, replaces it whole when saved again, and hands back a copy', async () => {
      const store = await make();
      const row = kind.make('a');
      await kind.save(store, row);
      expect(await kind.get(store, 'a')).toEqual(row);
      expect(await kind.get(store, 'b')).toBeUndefined();
      await kind.save(store, { ...row, codeHash: 'c2', wrong: 3 });
      expect(await kind.get(store, 'a')).toEqual({ ...row, codeHash: 'c2', wrong: 3 });
      const read = await kind.get(store, 'a');
      read!.codeHash = 'changed';
      read!.expiresAt.setUTCFullYear(1999);
      expect(await kind.get(store, 'a')).toEqual({ ...row, codeHash: 'c2', wrong: 3 });
    });

    it('counts each wrong code and says how many there have been', async () => {
      const store = await make();
      await kind.save(store, kind.make('a'));
      await kind.save(store, kind.make('b'));
      expect(await kind.wrong(store, 'a')).toBe(1);
      expect(await kind.wrong(store, 'a')).toBe(2);
      expect(await kind.wrong(store, 'b')).toBe(1);
      expect((await kind.get(store, 'a'))?.wrong).toBe(2);
    });

    it('counts every wrong code of several tried at once', async () => {
      const store = await make();
      await kind.save(store, kind.make('a'));
      const counts = await Promise.all([1, 2, 3, 4].map(() => kind.wrong(store, 'a')));
      expect([...counts].sort()).toEqual([1, 2, 3, 4]);
    });

    it('counts a wrong code for one it does not have as past any limit', async () => {
      const store = await make();
      expect(await kind.wrong(store, 'gone')).toBe(Number.POSITIVE_INFINITY);
    });

    it('sends a new code only while fewer than the most have been sent, leaving the wrong count alone', async () => {
      const store = await make();
      await kind.save(store, { ...kind.make('a'), wrong: 2 });
      for (let sent = 1; sent < kind.most; sent += 1) expect(await kind.resend(store, 'a', `c${sent + 1}`, later(sent))).toBe(true);
      expect(await kind.get(store, 'a')).toMatchObject({ sent: kind.most, codeHash: `c${kind.most}`, expiresAt: later(kind.most - 1), wrong: 2 });
      expect(await kind.resend(store, 'a', 'one-too-many', later(59))).toBe(false);
      expect(await kind.get(store, 'a')).toMatchObject({ sent: kind.most, codeHash: `c${kind.most}` });
      expect(await kind.resend(store, 'gone', 'c9', later(1))).toBe(false);
    });

    it('lets only as many new codes through as are left when asked at once', async () => {
      const store = await make();
      await kind.save(store, { ...kind.make('a'), sent: kind.most - 2 });
      const sent = await Promise.all([1, 2, 3, 4].map((n) => kind.resend(store, 'a', `c${n}`, later(n))));
      expect(sent.filter(Boolean)).toHaveLength(2);
      expect((await kind.get(store, 'a'))?.sent).toBe(kind.most);
    });

    it('removes it once, and says whether it was there', async () => {
      const store = await make();
      await kind.save(store, kind.make('a'));
      expect(await kind.remove(store, 'a')).toBe(true);
      expect(await kind.remove(store, 'a')).toBe(false);
      expect(await kind.get(store, 'a')).toBeUndefined();
    });
  });
}

export function accountsStoreContract(make: () => Promise<AccountsStore>, fromBefore: (members: readonly ProjectMemberBefore[]) => Promise<AccountsStore>): void {
  describe('accounts', () => {
    it('keeps an account as it was saved, replaces it whole when saved again, and forgets it when deleted', async () => {
      const store = await make();
      const alice = { ...person('alice'), roles: ['operator' as const], inviteAccounts: 3 };
      await store.saveUser(alice);
      await store.saveUser(person('bob'));
      expect(await store.getUserById('alice')).toEqual(alice);
      expect(await store.getUserById('nobody')).toBeUndefined();
      expect((await store.getUsers()).map((user) => user.id).sort()).toEqual(['alice', 'bob']);
      await store.saveUser({ ...person('alice'), emailVerified: false });
      expect(await store.getUserById('alice')).toEqual({ ...person('alice'), emailVerified: false });
      await store.deleteUser('alice');
      await store.deleteUser('alice');
      expect((await store.getUsers()).map((user) => user.id)).toEqual(['bob']);
    });

    it('keeps someone root signed in here by who root says they are, changing nothing else that was written about them meanwhile', async () => {
      const store = await make();
      const at = '2026-12-27T00:00:00.000Z';
      await store.savePersonFromRoot({ id: 'alice', email: 'alice@example.com' }, at);
      expect(await store.getUserById('alice')).toEqual({ id: 'alice', email: 'alice@example.com', emailVerified: true, twoFactorEnabled: false, everyEmailKept: true, createdAt: at });
      const removal = { startedAt: '2026-12-27T01:00:00.000Z', requestedBy: 'alice' };
      await store.saveUser({ ...person('alice'), defaultModelId: 'm1', removal });
      await store.savePersonFromRoot({ id: 'alice', email: 'new@example.com' }, at);
      expect(await store.getUserById('alice')).toEqual({ ...person('alice', 'new@example.com'), formerEmails: ['alice@example.com'], defaultModelId: 'm1', removal });
    });

    it('keeps every email root signed someone in with, each once and the latest first, and never the one they have now', async () => {
      const store = await make();
      const at = '2026-12-27T00:00:00.000Z';
      for (const email of ['a@example.com', 'a@example.com', 'b@example.com', 'a@example.com', 'c@example.com']) await store.savePersonFromRoot({ id: 'alice', email }, at);
      expect(await store.getUserById('alice')).toEqual({ id: 'alice', email: 'c@example.com', formerEmails: ['a@example.com', 'b@example.com'], emailVerified: true, twoFactorEnabled: false, everyEmailKept: true, createdAt: at });
    });

    it('hands back a copy, so changing what it read changes nothing stored', async () => {
      const store = await make();
      const alice = { ...person('alice'), signInLinks: [{ issuer: 'https://one.example', subject: 'a-1' }] };
      await store.saveUser(alice);
      const read = await store.getUserById('alice');
      read!.emailVerified = false;
      read!.signInLinks!.push({ issuer: 'https://two.example', subject: 'a-2' });
      (await store.getUsers())[0]!.email = 'changed@example.com';
      expect(await store.getUserById('alice')).toEqual(alice);
    });

    it('finds an account by the address as typed, trimmed and lowercased, against the address as saved', async () => {
      const store = await make();
      await store.saveUser(person('alice', 'alice@example.com'));
      await store.saveUser(person('shouty', 'Shouty@Example.com'));
      expect((await store.getUserByEmail('alice@example.com'))?.id).toBe('alice');
      expect((await store.getUserByEmail('  ALICE@Example.com '))?.id).toBe('alice');
      expect(await store.getUserByEmail('nobody@example.com')).toBeUndefined();
      expect(await store.getUserByEmail('shouty@example.com')).toBeUndefined();
      expect(await store.getUserByEmail('Shouty@Example.com')).toBeUndefined();
    });

    it('refuses a second account with an address another has, and lets an account be saved again', async () => {
      const store = await make();
      await store.saveUser(person('alice', 'same@example.com'));
      await expect(store.saveUser(person('bob', 'same@example.com'))).rejects.toMatchObject({ code: 11000 });
      await store.saveUser({ ...person('alice', 'same@example.com'), emailVerified: false });
      expect((await store.getUsers()).map((user) => user.id)).toEqual(['alice']);
    });

    it('gives an address to the account that has it now, and whoever had it keeps it as a former one and has none', async () => {
      const store = await make();
      await store.saveUser({ ...person('alice', 'same@example.com'), formerEmails: ['old@example.com'] });
      await store.saveUser(person('carol'));
      const at = '2026-12-27T00:00:00.000Z';
      const takes = (id: string, email: string) => store.savePersonFromRoot({ id, email }, at);
      await takes('bob', 'same@example.com');
      expect(await store.getUserById('bob')).toEqual({ id: 'bob', email: 'same@example.com', emailVerified: true, twoFactorEnabled: false, everyEmailKept: true, createdAt: at });
      expect(await store.getUserById('alice')).toEqual({ ...person('alice', ''), formerEmails: ['same@example.com', 'old@example.com'] });
      expect(await store.getUserById('carol')).toEqual(person('carol'));
      await takes('alice', 'carol@example.com');
      expect(await store.getUserById('alice')).toEqual({ ...person('alice', 'carol@example.com'), formerEmails: ['same@example.com', 'old@example.com'] });
      expect(await store.getUserById('carol')).toEqual({ ...person('carol', ''), formerEmails: ['carol@example.com'] });
      await takes('dora', 'same@example.com');
      expect((await store.getUsers()).filter((user) => user.email === '').map((user) => user.id).sort()).toEqual(['bob', 'carol']);
      expect(await store.getUserByEmail('')).toBeUndefined();
      await expect(store.saveUser(person('eve', 'same@example.com'))).rejects.toMatchObject({ code: 11000 });
    });

    it('finds an account by the provider that signs it in, issuer and subject together', async () => {
      const store = await make();
      await store.saveUser({ ...person('alice'), signInLinks: [{ issuer: 'https://one.example', subject: 'a-1' }, { issuer: 'https://two.example', subject: 'a-2' }] });
      await store.saveUser({ ...person('bob'), signInLinks: [{ issuer: 'https://one.example', subject: 'b-1' }] });
      await store.saveUser(person('carol'));
      expect((await store.getUserBySignInLink('https://two.example', 'a-2'))?.id).toBe('alice');
      expect((await store.getUserBySignInLink('https://one.example', 'b-1'))?.id).toBe('bob');
      expect(await store.getUserBySignInLink('https://one.example', 'a-2')).toBeUndefined();
      expect(await store.getUserBySignInLink('https://three.example', 'a-1')).toBeUndefined();
    });

    it('replaces everyone with the list it is given', async () => {
      const store = await make();
      await store.saveUser(person('alice'));
      await store.saveUser(person('bob'));
      await store.saveUserList([person('bob', 'bob2@example.com'), person('carol')]);
      expect((await store.getUsers()).map((user) => [user.id, user.email]).sort()).toEqual([['bob', 'bob2@example.com'], ['carol', 'carol@example.com']]);
      await store.saveUserList([]);
      expect(await store.getUsers()).toEqual([]);
    });

    it('turns every admin into an operator once, whatever roles they held, and says how many it moved', async () => {
      const store = await make();
      await store.saveUser(loose(person('boss'), { isAdmin: true }));
      await store.saveUser(loose(person('both'), { isAdmin: true, roles: ['operator'] }));
      await store.saveUser(loose(person('plain'), { isAdmin: false }));
      await store.saveUser(person('other'));
      expect(await store.grantOperatorToAdmins()).toBe(2);
      expect(await store.getUserById('boss')).toEqual({ ...person('boss'), roles: ['operator'] });
      expect(await store.getUserById('both')).toEqual({ ...person('both'), roles: ['operator'] });
      expect(await store.getUserById('plain')).toEqual(person('plain'));
      expect(await store.getUserById('other')).toEqual(person('other'));
      expect(await store.grantOperatorToAdmins()).toBe(0);
    });

    it('forgets the GitHub token an account saved under Settings › Connections, keeping its other credentials, once', async () => {
      const store = await make();
      await store.saveUser(loose(person('both'), { credentials: { github: { token: 'sealed' }, huggingface: { hfToken: 'sealed-hf' } } }));
      await store.saveUser(loose(person('only'), { credentials: { github: { token: 'sealed', username: 'octo' } } }));
      await store.saveUser({ ...person('none'), credentials: { huggingface: { hfToken: 'sealed-hf' } } });
      expect(await store.dropGitHubCredentials()).toBe(2);
      expect(await store.getUserById('both')).toEqual({ ...person('both'), credentials: { huggingface: { hfToken: 'sealed-hf' } } });
      expect(await store.getUserById('only')).toEqual({ ...person('only'), credentials: {} });
      expect(await store.getUserById('none')).toEqual({ ...person('none'), credentials: { huggingface: { hfToken: 'sealed-hf' } } });
      expect(await store.dropGitHubCredentials()).toBe(0);
    });

    it('forgets models that are gone as anyone\'s default, leaving every other default and field as it was', async () => {
      const store = await make();
      await store.saveUser({ ...person('on-gone'), defaultModelId: 'gone-1', globalModelOverride: true });
      await store.saveUser({ ...person('on-other-gone'), defaultModelId: 'gone-2' });
      await store.saveUser({ ...person('on-kept'), defaultModelId: 'kept' });
      await store.saveUser(person('none'));
      await store.forgetDefaultModels(['gone-1', 'gone-2']);
      expect(await store.getUserById('on-gone')).toEqual({ ...person('on-gone'), globalModelOverride: true });
      expect(await store.getUserById('on-other-gone')).toEqual(person('on-other-gone'));
      expect(await store.getUserById('on-kept')).toEqual({ ...person('on-kept'), defaultModelId: 'kept' });
      expect(await store.getUserById('none')).toEqual(person('none'));
    });
  });

  describe('invites', () => {
    it('keeps an invite as it was saved, replaces it whole, and finds it by its code or its hash', async () => {
      const store = await make();
      const first = invite('i1', 'code-1', { email: 'a@example.com', expiresAt: '2030-01-01T00:00:00.000Z', project: { name: 'P', role: 'client', join: 'tok' }, makesAccount: true });
      await store.saveInvite(first);
      await store.saveInvite(invite('i2', 'code-2'));
      expect(await store.getInviteByCode('code-1')).toEqual(first);
      expect(await store.getInviteByHash(inviteCodeHash('code-2'))).toEqual(invite('i2', 'code-2'));
      expect(await store.getInviteByCode('code-3')).toBeUndefined();
      expect(await store.getInviteByHash('nothing')).toBeUndefined();
      await store.saveInvite({ ...first, email: 'b@example.com' });
      expect((await store.getInviteByCode('code-1'))?.email).toBe('b@example.com');
      expect((await store.getInvites()).map((held) => held.id).sort()).toEqual(['i1', 'i2']);
    });

    it('hands back a copy, so changing what it read changes nothing stored', async () => {
      const store = await make();
      await store.saveInvite(invite('i1', 'code-1', { project: { name: 'P', role: 'client', join: 'tok' } }));
      const read = await store.getInviteByCode('code-1');
      read!.createdBy = 'someone';
      read!.project!.name = 'changed';
      (await store.getInvites())[0]!.email = 'changed@example.com';
      expect(await store.getInviteByCode('code-1')).toEqual(invite('i1', 'code-1', { project: { name: 'P', role: 'client', join: 'tok' } }));
    });

    it('spends an invite once, by its code or its hash, and says who and when', async () => {
      const store = await make();
      await store.saveInvite(invite('i1', 'code-1'));
      await store.saveInvite(invite('i2', 'code-2'));
      expect(await store.claimInvite('code-1', 'alice', '2026-10-02T00:00:00.000Z')).toBe(true);
      expect(await store.claimInvite('code-1', 'bob', '2026-10-03T00:00:00.000Z')).toBe(false);
      expect(await store.getInviteByCode('code-1')).toMatchObject({ usedBy: 'alice', usedAt: '2026-10-02T00:00:00.000Z' });
      expect(await store.claimInviteByHash(inviteCodeHash('code-2'), 'bob', '2026-10-04T00:00:00.000Z')).toBe(true);
      expect(await store.claimInviteByHash(inviteCodeHash('code-2'), 'carol', '2026-10-05T00:00:00.000Z')).toBe(false);
      expect(await store.getInviteByCode('code-2')).toMatchObject({ usedBy: 'bob' });
      expect(await store.claimInvite('never-made', 'dave', '2026-10-06T00:00:00.000Z')).toBe(false);
    });

    it('leaves out a field saved as undefined, so an invite saved with an undefined usedBy can still be spent once', async () => {
      const store = await make();
      await store.saveInvite(loosely(invite('i1', 'code-1'), { usedBy: undefined, email: undefined }));
      const stored = await store.getInviteByCode('code-1');
      expect(stored).toEqual(invite('i1', 'code-1'));
      expect(stored).not.toHaveProperty('usedBy');
      expect(await store.claimInvite('code-1', 'alice', '2026-10-02T00:00:00.000Z')).toBe(true);
      expect(await store.claimInvite('code-1', 'bob', '2026-10-02T00:00:00.000Z')).toBe(false);
    });

    it('lets only one of several people spending the same invite at once have it', async () => {
      const store = await make();
      await store.saveInvite(invite('i1', 'code-1'));
      const won = await Promise.all(['a', 'b', 'c', 'd', 'e'].map((who) => store.claimInvite('code-1', who, '2026-10-02T00:00:00.000Z')));
      expect(won.filter(Boolean)).toHaveLength(1);
      const winner = ['a', 'b', 'c', 'd', 'e'][won.indexOf(true)];
      expect((await store.getInviteByCode('code-1'))?.usedBy).toBe(winner);
    });

    it('makes the first account the first admin once, and lists that as an invite already used', async () => {
      const store = await make();
      const won = await Promise.all(['a', 'b', 'c', 'd'].map((who) => store.claimFirstAdmin(who, '2026-10-02T00:00:00.000Z')));
      expect(won.filter(Boolean)).toHaveLength(1);
      const winner = ['a', 'b', 'c', 'd'][won.indexOf(true)];
      expect(await store.claimFirstAdmin('late', '2026-10-03T00:00:00.000Z')).toBe(false);
      expect(await store.getInvites()).toEqual([{ id: 'first-admin', createdBy: 'setup', createdAt: '2026-10-02T00:00:00.000Z', usedBy: winner, usedAt: '2026-10-02T00:00:00.000Z' }]);
    });

    it('turns invites saved with their code into ones held by hash, expiring the unused, and says how many', async () => {
      const store = await make();
      await store.saveInvite({ id: 'plain', code: 'secret-1', createdBy: 'owner-1', createdAt: '2026-10-01T00:00:00.000Z' });
      await store.saveInvite({ id: 'dated', code: 'secret-2', createdBy: 'owner-1', createdAt: '2026-10-01T00:00:00.000Z', expiresAt: '2027-01-01T00:00:00.000Z' });
      await store.saveInvite({ id: 'used', code: 'secret-3', createdBy: 'owner-1', createdAt: '2026-10-01T00:00:00.000Z', usedBy: 'alice', usedAt: '2026-10-02T00:00:00.000Z' });
      await store.saveInvite(invite('hashed', 'secret-4'));
      expect(await store.hashInviteCodes('2026-12-01T00:00:00.000Z')).toBe(3);
      expect(await store.getInviteByCode('secret-1')).toEqual({ id: 'plain', codeHash: inviteCodeHash('secret-1'), createdBy: 'owner-1', createdAt: '2026-10-01T00:00:00.000Z', expiresAt: '2026-12-01T00:00:00.000Z' });
      expect(await store.getInviteByCode('secret-2')).toMatchObject({ id: 'dated', expiresAt: '2027-01-01T00:00:00.000Z' });
      expect(await store.getInviteByCode('secret-3')).toEqual({ id: 'used', codeHash: inviteCodeHash('secret-3'), createdBy: 'owner-1', createdAt: '2026-10-01T00:00:00.000Z', usedBy: 'alice', usedAt: '2026-10-02T00:00:00.000Z' });
      expect(await store.getInviteByCode('secret-4')).toEqual(invite('hashed', 'secret-4'));
      expect(await store.hashInviteCodes('2026-12-01T00:00:00.000Z')).toBe(0);
    });

    it('holds the limits on project invites as saved, and none until they are', async () => {
      const store = await make();
      expect(await store.getInviteLimits()).toBeUndefined();
      await store.saveInviteLimits({ accounts: 4, perHour: 7 });
      expect(await store.getInviteLimits()).toEqual({ accounts: 4, perHour: 7 });
      await store.saveInviteLimits({ accounts: 0, perHour: 1 });
      expect(await store.getInviteLimits()).toEqual({ accounts: 0, perHour: 1 });
    });
  });

  emailedCodeContract<PendingSignUp>({
    noun: 'sign-ups waiting for their emailed code',
    most: SIGN_UP_CODES_SENT,
    make: signUp,
    save: (store, row) => store.savePendingSignUp(row),
    get: (store, id) => store.getPendingSignUp(id),
    wrong: (store, id) => store.wrongSignUpCode(id),
    resend: (store, id, codeHash, expiresAt) => store.newSignUpCode(id, codeHash, expiresAt),
    remove: (store, id) => store.deletePendingSignUp(id),
  }, make);

  emailedCodeContract<PasswordReset>({
    noun: 'password resets waiting for their emailed code',
    most: RESET_CODES_SENT,
    make: reset,
    save: (store, row) => store.savePasswordReset(row),
    get: (store, id) => store.getPasswordReset(id),
    wrong: (store, id) => store.wrongResetCode(id),
    resend: (store, id, codeHash, expiresAt) => store.newResetCode(id, codeHash, expiresAt),
    remove: (store, id) => store.deletePasswordReset(id),
  }, make);

  describe('two-factor codes', () => {
    it('keeps a code as it was saved, replaces it when saved again, and hands back a copy', async () => {
      const store = await make();
      await store.saveTwoFactorCode(twoFactor('sign-in:alice', 'alice'));
      expect(await store.getTwoFactorCode('sign-in:alice')).toEqual(twoFactor('sign-in:alice', 'alice'));
      expect(await store.getTwoFactorCode('sign-in:bob')).toBeUndefined();
      await store.saveTwoFactorCode({ ...twoFactor('sign-in:alice', 'alice'), codeHash: 'h2' });
      const read = await store.getTwoFactorCode('sign-in:alice');
      expect(read?.codeHash).toBe('h2');
      read!.expiresAt.setUTCFullYear(1999);
      expect(await store.getTwoFactorCode('sign-in:alice')).toEqual({ ...twoFactor('sign-in:alice', 'alice'), codeHash: 'h2' });
    });

    it('hands a code out once, however many ask at once', async () => {
      const store = await make();
      await store.saveTwoFactorCode(twoFactor('confirm:alice', 'alice'));
      const taken = await Promise.all([1, 2, 3, 4].map(() => store.takeTwoFactorCode('confirm:alice')));
      expect(taken.filter(Boolean)).toHaveLength(1);
      expect(await store.getTwoFactorCode('confirm:alice')).toBeUndefined();
      expect(await store.takeTwoFactorCode('confirm:alice')).toBe(false);
    });

    it('drops every code of one person and no one else\'s', async () => {
      const store = await make();
      await store.saveTwoFactorCode(twoFactor('sign-in:alice', 'alice'));
      await store.saveTwoFactorCode(twoFactor('confirm:alice', 'alice'));
      await store.saveTwoFactorCode(twoFactor('sign-in:bob', 'bob'));
      await store.dropTwoFactorCodesOf('alice');
      await store.dropTwoFactorCodesOf('nobody');
      expect(await store.getTwoFactorCode('sign-in:alice')).toBeUndefined();
      expect(await store.getTwoFactorCode('confirm:alice')).toBeUndefined();
      expect(await store.getTwoFactorCode('sign-in:bob')).toEqual(twoFactor('sign-in:bob', 'bob'));
    });
  });

  describe('remembered browsers', () => {
    it('keeps a browser as it was saved, renews it when saved again, and hands back a copy', async () => {
      const store = await make();
      await store.saveRememberedBrowser(browser('b1', 'alice'));
      expect(await store.getRememberedBrowser('b1')).toEqual(browser('b1', 'alice'));
      expect(await store.getRememberedBrowser('b2')).toBeUndefined();
      await store.saveRememberedBrowser({ ...browser('b1', 'alice'), expiresAt: later(9) });
      const read = await store.getRememberedBrowser('b1');
      expect(read?.expiresAt).toEqual(later(9));
      read!.expiresAt.setUTCFullYear(1999);
      expect(await store.getRememberedBrowser('b1')).toEqual({ ...browser('b1', 'alice'), expiresAt: later(9) });
    });

    it('forgets every browser of one person but the one kept, and no one else\'s', async () => {
      const store = await make();
      await store.saveRememberedBrowser(browser('b1', 'alice'));
      await store.saveRememberedBrowser(browser('b2', 'alice'));
      await store.saveRememberedBrowser(browser('b3', 'alice'));
      await store.saveRememberedBrowser(browser('b4', 'bob'));
      await store.forgetBrowsersOf('alice', 'b2');
      expect(await store.getRememberedBrowser('b1')).toBeUndefined();
      expect(await store.getRememberedBrowser('b2')).toEqual(browser('b2', 'alice'));
      expect(await store.getRememberedBrowser('b3')).toBeUndefined();
      await store.forgetBrowsersOf('alice');
      expect(await store.getRememberedBrowser('b2')).toBeUndefined();
      expect(await store.getRememberedBrowser('b4')).toEqual(browser('b4', 'bob'));
    });
  });

  describe('what is shared with whom', () => {
    const shop = { instanceId: 'inst-ann', projectId: 'p1', name: 'Shop', role: 'collaborator' as const };
    const p1 = { kind: 'project' as const, id: 'p1' };
    const p2 = { kind: 'project' as const, id: 'p2' };
    const collaboratorInvite = (id: string, code: string, email: string, project = shop) => invite(id, code, { createdBy: 'ann', email, expiresAt: '2030-01-01T00:00:00.000Z', project });

    it('records a project shared with someone the moment their sign-up spends a project invite, as having made an account', async () => {
      const store = await make();
      await store.saveInvite(collaboratorInvite('i1', 'code-1', 'cy@example.com'));
      expect(await store.claimInviteByHash(inviteCodeHash('code-1'), 'cy', '2026-12-18T10:00:00.000Z')).toBe(true);
      expect(await store.getInviteByCode('code-1')).toMatchObject({ usedBy: 'cy', makesAccount: true });
      expect(await store.shares({ instanceId: 'inst-ann', to: p1 })).toEqual([
        { id: 'inst-ann:project:p1:cy', instanceId: 'inst-ann', to: { kind: 'project', id: 'p1', name: 'Shop' }, ownerId: 'ann', personId: 'cy', email: 'cy@example.com', joinedAt: '2026-12-18T10:00:00.000Z' },
      ]);
    });

    it('lets an existing account join once by an open invite, not making an account, and never by a withdrawn one', async () => {
      const store = await make();
      await store.saveInvite(collaboratorInvite('i1', 'code-1', 'bo@example.com'));
      await store.saveInvite({ ...collaboratorInvite('i2', 'code-2', 'dee@example.com'), withdrawnAt: '2026-12-18T09:00:00.000Z' });
      expect(await store.joinByInvite(inviteCodeHash('code-1'), 'bo', '2026-12-18T10:00:00.000Z')).toBe(true);
      expect(await store.joinByInvite(inviteCodeHash('code-1'), 'eve', '2026-12-18T10:01:00.000Z')).toBe(false);
      expect(await store.joinByInvite(inviteCodeHash('code-2'), 'dee', '2026-12-18T10:02:00.000Z')).toBe(false);
      expect(await store.claimInviteByHash(inviteCodeHash('code-2'), 'dee', '2026-12-18T10:02:00.000Z')).toBe(false);
      expect(await store.getInviteByCode('code-1')).toMatchObject({ usedBy: 'bo', makesAccount: false });
      expect((await store.shares({ personId: 'bo' })).map((share) => share.id)).toEqual(['inst-ann:project:p1:bo']);
      expect(await store.shares({ personId: 'dee' })).toEqual([]);
    });

    it('withdraws only an invite still waiting on that project', async () => {
      const store = await make();
      await store.saveInvite(collaboratorInvite('i1', 'code-1', 'bo@example.com'));
      await store.saveInvite(collaboratorInvite('i2', 'code-2', 'cy@example.com', { ...shop, projectId: 'p2' }));
      expect(await store.withdrawInvite('i2', 'inst-ann', p1, '2026-12-18T10:00:00.000Z')).toBe(false);
      expect(await store.withdrawInvite('i1', 'inst-ann', p1, '2026-12-18T10:00:00.000Z')).toBe(true);
      expect(await store.withdrawInvite('i1', 'inst-ann', p1, '2026-12-18T10:01:00.000Z')).toBe(false);
      expect(await store.getInviteByCode('code-1')).toMatchObject({ withdrawnAt: '2026-12-18T10:00:00.000Z' });
      expect(await store.getInviteByCode('code-2')).not.toHaveProperty('withdrawnAt');
    });

    it('shares an app on its own with the role its invite names when the invite is spent, and withdraws only an invite still waiting for that app', async () => {
      const store = await make();
      const books = { instanceId: 'inst-ann', app: 'odoo-2', name: 'Books', as: 'user' };
      const booksApp = { kind: 'app' as const, id: 'odoo-2' };
      await store.saveInvite(invite('a1', 'code-a1', { createdBy: 'ann', email: 'bo@example.com', expiresAt: '2030-01-01T00:00:00.000Z', app: books }));
      await store.saveInvite(invite('a2', 'code-a2', { createdBy: 'ann', email: 'cy@example.com', expiresAt: '2030-01-01T00:00:00.000Z', app: books }));
      expect(await store.joinByInvite(inviteCodeHash('code-a1'), 'bo', '2026-12-18T10:00:00.000Z')).toBe(true);
      expect(await store.shares({ instanceId: 'inst-ann', to: booksApp })).toEqual([
        { id: 'inst-ann:app:odoo-2:bo', instanceId: 'inst-ann', to: { kind: 'app', id: 'odoo-2', name: 'Books' }, ownerId: 'ann', personId: 'bo', email: 'bo@example.com', joinedAt: '2026-12-18T10:00:00.000Z', as: 'user' },
      ]);
      expect(await store.shares({ instanceId: 'inst-ann', to: p1 })).toEqual([]);
      expect(await store.setShareRole({ instanceId: 'inst-ann', to: booksApp, personId: 'bo' }, { as: 'admin' })).toMatchObject({ as: 'admin' });
      expect(await store.withdrawInvite('a2', 'inst-ann', p1, '2026-12-18T10:00:00.000Z')).toBe(false);
      expect(await store.withdrawInvite('a2', 'inst-ann', { kind: 'app', id: 'odoo-3' }, '2026-12-18T10:00:00.000Z')).toBe(false);
      expect(await store.withdrawInvite('a2', 'inst-ann', booksApp, '2026-12-18T10:00:00.000Z')).toBe(true);
      expect(await store.getInviteByCode('code-a2')).toMatchObject({ withdrawnAt: '2026-12-18T10:00:00.000Z' });
      expect((await store.removeSharesTo('inst-ann', booksApp)).map((share) => share.id)).toEqual(['inst-ann:app:odoo-2:bo']);
    });

    it('removes one share, everything one person holds on one Koala, or everyone from a deleted project, saying what it removed', async () => {
      const store = await make();
      for (const [code, who, project] of [['c1', 'bo', shop], ['c2', 'cy', shop], ['c3', 'bo', { ...shop, projectId: 'p2' }], ['c4', 'cy', { ...shop, projectId: 'p2' }], ['c5', 'cy', { ...shop, instanceId: 'inst-dee' }]] as const) {
        await store.saveInvite(collaboratorInvite(code, code, `${who}@example.com`, project));
        await store.joinByInvite(inviteCodeHash(code), who, '2026-12-18T10:00:00.000Z');
      }
      expect(await store.removeShare({ instanceId: 'inst-ann', to: p1, personId: 'bo' })).toMatchObject({ personId: 'bo', to: { kind: 'project', id: 'p1', name: 'Shop' } });
      expect(await store.removeShare({ instanceId: 'inst-ann', to: p1, personId: 'bo' })).toBeUndefined();
      expect((await store.shares({ personId: 'bo' })).map((share) => share.to.id)).toEqual(['p2']);
      expect((await store.removeSharesTo('inst-ann', p1)).map((share) => share.personId)).toEqual(['cy']);
      expect(await store.shares({ instanceId: 'inst-ann', to: p1 })).toEqual([]);
      expect((await store.removeSharesOf('inst-ann', 'cy')).map((share) => share.id)).toEqual(['inst-ann:project:p2:cy']);
      expect((await store.shares({ instanceId: 'inst-ann' })).map((share) => share.id)).toEqual(['inst-ann:project:p2:bo']);
      expect((await store.shares({ personId: 'cy' })).map((share) => share.id)).toEqual(['inst-dee:project:p1:cy']);
      expect(await store.removeSharesOf('inst-ann', 'nobody')).toEqual([]);
    });

    it('keeps the role each person holds on a project and their own additions and removals, replacing them whole, and says when no one is there to change', async () => {
      const store = await make();
      await store.saveInvite(collaboratorInvite('c1', 'c1', 'bo@example.com'));
      await store.joinByInvite(inviteCodeHash('c1'), 'bo', '2026-12-18T10:00:00.000Z');
      expect(await store.setShareRole({ instanceId: 'inst-ann', to: p1, personId: 'bo' }, { as: 'builder', plus: ['see-env'], minus: ['work'] })).toMatchObject({ personId: 'bo', as: 'builder', plus: ['see-env'], minus: ['work'] });
      expect((await store.shares({ personId: 'bo' }))[0]).toMatchObject({ as: 'builder', plus: ['see-env'], minus: ['work'] });
      const plain = await store.setShareRole({ instanceId: 'inst-ann', to: p1, personId: 'bo' }, {});
      expect(plain).not.toHaveProperty('as');
      expect((await store.shares({ personId: 'bo' }))[0]).toEqual({ id: 'inst-ann:project:p1:bo', instanceId: 'inst-ann', to: { kind: 'project', id: 'p1', name: 'Shop' }, ownerId: 'ann', personId: 'bo', email: 'bo@example.com', joinedAt: '2026-12-18T10:00:00.000Z' });
      expect(await store.setShareRole({ instanceId: 'inst-ann', to: p1, personId: 'cy' }, { as: 'builder' })).toBeUndefined();
      expect(await store.setShareRole({ instanceId: 'inst-ann', to: p2, personId: 'bo' }, { as: 'builder' })).toBeUndefined();
      expect(await store.shares({ personId: 'cy' })).toEqual([]);
    });

    it('removes with an account what is shared with it and what its own Koala shares', async () => {
      const store = await make();
      await store.saveInvite(collaboratorInvite('c1', 'c1', 'bo@example.com'));
      await store.joinByInvite(inviteCodeHash('c1'), 'bo', '2026-12-18T10:00:00.000Z');
      await store.saveInvite({ ...collaboratorInvite('c2', 'c2', 'ann@example.com', { ...shop, instanceId: 'inst-bo' }), createdBy: 'bo' });
      await store.joinByInvite(inviteCodeHash('c2'), 'ann', '2026-12-18T10:00:00.000Z');
      await store.saveInvite({ ...collaboratorInvite('c3', 'c3', 'cy@example.com', { ...shop, instanceId: 'inst-dee' }), createdBy: 'dee' });
      await store.joinByInvite(inviteCodeHash('c3'), 'cy', '2026-12-18T10:00:00.000Z');
      expect(await store.accountLeftovers('bo')).toEqual({ shares: 2 });
      expect(await store.removeAccountRecords('bo', nothingRelated)).toEqual({ shares: 2 });
      expect((await store.shares({ instanceId: 'inst-dee' })).map((share) => share.personId)).toEqual(['cy']);
    });

    it('moves each project membership kept from before shares into a share of that project, keeping its role, once', async () => {
      const store = await fromBefore([
        { id: 'inst-ann:p1:bo', instanceId: 'inst-ann', projectId: 'p1', projectName: 'Shop', ownerId: 'ann', personId: 'bo', email: 'bo@example.com', joinedAt: '2026-12-18T10:00:00.000Z', as: 'builder', minus: ['work'] },
        { id: 'inst-ann:p2:cy', instanceId: 'inst-ann', projectId: 'p2', projectName: 'Blog', ownerId: 'ann', personId: 'cy', email: 'cy@example.com', joinedAt: '2026-12-19T10:00:00.000Z' },
      ]);
      expect(await store.moveProjectMembersToShares()).toEqual({ moved: 2 });
      expect(await store.shares({ instanceId: 'inst-ann' })).toEqual([
        { id: 'inst-ann:project:p1:bo', instanceId: 'inst-ann', to: { kind: 'project', id: 'p1', name: 'Shop' }, ownerId: 'ann', personId: 'bo', email: 'bo@example.com', joinedAt: '2026-12-18T10:00:00.000Z', as: 'builder', minus: ['work'] },
        { id: 'inst-ann:project:p2:cy', instanceId: 'inst-ann', to: { kind: 'project', id: 'p2', name: 'Blog' }, ownerId: 'ann', personId: 'cy', email: 'cy@example.com', joinedAt: '2026-12-19T10:00:00.000Z' },
      ]);
      expect(await store.moveProjectMembersToShares()).toEqual({ moved: 0 });
      expect(await store.accountLeftovers('bo')).toEqual({ shares: 1 });
    });
  });

  describe('the record of security events', () => {
    it('gives a person their own events, newest first, and older ones after the last one shown', async () => {
      const store = await make();
      for (const minute of [1, 3, 2]) await store.addSecurityEvent(happened(`e${minute}`, 'ann', minute));
      await store.addSecurityEvent(happened('e2b', 'ann', 2));
      await store.addSecurityEvent(happened('b1', 'bo', 9));
      const ids = async (page: Parameters<AccountsStore['securityEventsOf']>[1]) => (await store.securityEventsOf('ann', page)).map((event) => event.id);
      expect(await ids({ limit: 10 })).toEqual(['e3', 'e2b', 'e2', 'e1']);
      expect(await ids({ limit: 2 })).toEqual(['e3', 'e2b']);
      expect(await ids({ limit: 10, before: { at: happened('e2b', 'ann', 2).at, id: 'e2b' } })).toEqual(['e2', 'e1']);
      expect(await store.securityEventsOf('nobody', { limit: 10 })).toEqual([]);
    });

    it('hands an event back as it was written, and never writes over one', async () => {
      const store = await make();
      const event = happened('e1', 'ann', 1, { newBrowser: true, koala: { instanceId: 'i1', ownerId: 'bo', app: 'Nextcloud' }, address: '203.0.113.4', device: undefined });
      await store.addSecurityEvent(event);
      await expect(store.addSecurityEvent({ ...event, kind: 'password-changed' })).rejects.toThrow();
      const { device: _device, ...written } = event;
      expect(await store.securityEventsOf('ann', { limit: 1 })).toEqual([written]);
      expect([await store.hasSecurityEvent('e1'), await store.hasSecurityEvent('e2')]).toEqual([true, false]);
    });

    it('finds one event for the person it is about, and for no one else', async () => {
      const store = await make();
      const event = happened('e1', 'ann', 1, { cli: { signIn: 'grant-1', code: { askedFrom: '198.51.100.7' } } });
      await store.addSecurityEvent(event);
      expect(await store.securityEventOf('ann', 'e1')).toEqual(event);
      expect([await store.securityEventOf('bo', 'e1'), await store.securityEventOf('ann', 'e2')]).toEqual([undefined, undefined]);
    });

    it('finds the sign-ins to one Koala by everyone but its owner, and no other event', async () => {
      const store = await make();
      const on = (instanceId: string) => ({ koala: { instanceId, ownerId: 'bo' } });
      await store.addSecurityEvent(happened('ann-1', 'ann', 1, on('i1')));
      await store.addSecurityEvent(happened('cy-2', 'cy', 2, on('i1')));
      await store.addSecurityEvent(happened('bo-3', 'bo', 3, on('i1')));
      await store.addSecurityEvent(happened('ann-4', 'ann', 4, on('i2')));
      await store.addSecurityEvent(happened('ann-5', 'ann', 5));
      await store.addSecurityEvent(happened('ann-6', 'ann', 6, { kind: 'password-changed', ...on('i1') }));
      const ids = async (instanceId: string, page: EventsPage = { limit: 10 }) => (await store.signInsTo(instanceId, page)).map((event) => event.id);
      expect(await ids('i1')).toEqual(['cy-2', 'ann-1']);
      expect(await ids('i1', { limit: 10, before: { at: happened('cy-2', 'cy', 2).at, id: 'cy-2' } })).toEqual(['ann-1']);
      expect(await ids('i9')).toEqual([]);
    });
  });

  describe('security emails waiting to be sent', () => {
    it('keeps each until it is sent, oldest first, counting the tries and the last reason', async () => {
      const store = await make();
      await store.queueSecurityMail(waitingMail('m2', 2));
      await store.queueSecurityMail(waitingMail('m1', 1));
      expect((await store.securityMails()).map((mail) => mail.id)).toEqual(['m1', 'm2']);
      await store.securityMailTried('m1', { at: '2026-12-29T15:00:00.000Z', error: 'the mail server did not answer' });
      await store.securityMailTried('m1', { at: '2026-12-29T15:01:00.000Z', error: 'still nothing' });
      expect((await store.securityMails())[0]).toEqual({ ...waitingMail('m1', 1), attempts: 2, lastTriedAt: '2026-12-29T15:01:00.000Z', lastError: 'still nothing' });
      await store.securityMailTried('m2', { at: '2026-12-29T15:02:00.000Z', error: 'no such mailbox', refusedUntil: later(9) });
      expect((await store.securityMails())[1]).toEqual({ ...waitingMail('m2', 2), attempts: 1, lastTriedAt: '2026-12-29T15:02:00.000Z', lastError: 'no such mailbox', refused: true, expiresAt: later(9) });
      await store.securityMailSent('m1');
      expect((await store.securityMails()).map((mail) => mail.id)).toEqual(['m2']);
    });

    it('is heard when a new one is written, by whichever process writes it, and not when one is tried', async () => {
      const store = await make();
      const heard: number[] = [];
      let finish!: () => void;
      const done = new Promise<void>((resolve) => { finish = resolve; });
      const watching = store.watchNewSecurityMails(() => { heard.push(heard.length + 1); if (heard.length === 2) finish(); });
      await watching.ready;
      await store.queueSecurityMail(waitingMail('m1', 1));
      await store.securityMailTried('m1', { at: '2026-12-29T15:00:00.000Z', error: 'no answer' });
      await store.queueSecurityMail(waitingMail('m2', 2));
      await done;
      await watching.close();
      expect(heard).toEqual([1, 2]);
    });
  });

  describe('the browsers an account was ever signed in from', () => {
    it('calls the very first one first, another new, and one seen before known, for each account apart', async () => {
      const store = await make();
      expect(await store.browserSeen('ann', 'laptop')).toBe('first');
      await store.rememberSeenBrowser('ann', 'laptop', '2026-12-29T14:00:00.000Z');
      expect(await store.browserSeen('ann', 'laptop')).toBe('known');
      expect(await store.browserSeen('ann', 'phone')).toBe('new');
      expect(await store.browserSeen('bo', 'laptop')).toBe('first');
      await store.rememberSeenBrowser('ann', 'laptop', '2026-12-30T14:00:00.000Z');
      expect(await store.accountLeftovers('ann')).toEqual({ seenBrowsers: 1 });
    });

    it('still knows it once every session and remembered browser of the account has ended', async () => {
      const store = await make();
      await store.rememberSeenBrowser('ann', 'laptop', '2026-12-29T14:00:00.000Z');
      await store.forgetBrowsersOf('ann');
      expect(await store.browserSeen('ann', 'laptop')).toBe('known');
    });
  });

  it('removes with an account its security events, the emails about them still waiting, and the browsers it was seen in', async () => {
    const store = await make();
    await store.addSecurityEvent(happened('e1', 'ann', 1));
    await store.addSecurityEvent(happened('b1', 'bo', 1));
    await store.queueSecurityMail(waitingMail('m1', 1));
    await store.rememberSeenBrowser('ann', 'laptop', '2026-12-29T14:00:00.000Z');
    expect(await store.removeAccountRecords('ann', nothingRelated)).toEqual({ securityEvents: 1, securityMails: 1, seenBrowsers: 1 });
    expect(await store.accountLeftovers('ann')).toEqual({});
    expect(await store.securityEventsOf('bo', { limit: 10 })).toHaveLength(1);
  });

  describe('removing an account', () => {
    it('finds nothing of the account\'s work among the records it keeps itself', async () => {
      const store = await make();
      await store.saveUser(person('alice'));
      expect(await store.accountIds('alice')).toEqual({ runIds: [], treeIds: [], conversationIds: [], proposalIds: [], projectIds: [], buildWorkflowIds: [] });
    });

    it('counts what is left of an account, and removes it, in the records it keeps', async () => {
      const store = await make();
      await store.saveUser(person('alice'));
      await store.saveUser(person('bob'));
      await store.saveTwoFactorCode(twoFactor('sign-in:alice', 'alice'));
      await store.saveTwoFactorCode(twoFactor('confirm:alice', 'alice'));
      await store.saveTwoFactorCode(twoFactor('sign-in:bob', 'bob'));
      await store.saveRememberedBrowser(browser('b-alice', 'alice'));
      await store.saveRememberedBrowser(browser('b-bob', 'bob'));
      await store.savePasswordReset(reset('r-alice'));
      await store.savePasswordReset({ ...reset('r-bob'), ownerId: 'bob' });
      await store.savePasswordReset({ id: 'r-nobody', email: 'x@example.com', codeHash: 'c', wrong: 0, sent: 1, expiresAt: later(0) });
      await store.saveInvite(invite('i1', 'code-1', { createdBy: 'alice' }));
      await store.savePendingSignUp(signUp('s1'));
      expect(await store.accountLeftovers('alice')).toEqual({ rememberedBrowsers: 1, twoFactorCodes: 2, users: 1 });
      expect(await store.accountLeftovers('owner-1')).toEqual({ passwordResets: 1 });
      expect(await store.accountLeftovers('nobody')).toEqual({});
      expect(await store.removeAccountRecords('alice', nothingRelated)).toEqual({ rememberedBrowsers: 1, twoFactorCodes: 2, users: 1 });
      expect(await store.getRememberedBrowser('b-bob')).toBeDefined();
      expect(await store.accountLeftovers('alice')).toEqual({});
      expect(await store.getUserById('alice')).toBeUndefined();
      expect(await store.getUserById('bob')).toEqual(person('bob'));
      expect(await store.getTwoFactorCode('sign-in:bob')).toBeDefined();
      expect(await store.getPasswordReset('r-bob')).toBeDefined();
      expect(await store.getInviteByCode('code-1')).toBeDefined();
      expect(await store.getPendingSignUp('s1')).toBeDefined();
      expect(await store.removeAccountRecords('owner-1', nothingRelated)).toEqual({ passwordResets: 1 });
      expect(await store.removeAccountRecords('nobody', nothingRelated)).toEqual({});
    });
  });
}
