import { describe, expect, it, vi } from 'vitest';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import type { UserMetadata } from '../../platform/lib/types.js';
import { prepareProviderLink } from './provider-link.js';
import { SecurityEvents } from './SecurityEvents.js';

const person = (id: string, extra: Partial<UserMetadata> = {}): UserMetadata => ({ id, email: `${id}@example.com`, twoFactorEnabled: false, emailVerified: true, createdAt: 't', ...extra });

async function set() {
  const db = memoryDatabase();
  await db.accounts.saveUser(person('ann', { signInLinks: [{ issuer: 'https://accounts.google.com', subject: '1' }, { issuer: 'https://github.com', subject: '2' }] }));
  await db.accounts.saveUser(person('bo'));
  const prepare = (userId: string, email: string) => prepareProviderLink({ store: db.accounts, security: new SecurityEvents({ db }) }, userId, email);
  const events = async () => (await db.accounts.securityEventsOf('ann', { limit: 10 })).map(({ id: _id, at: _at, ownerId: _ownerId, ...event }) => event);
  return { db, prepare, events };
}

describe('whoever runs root readying an account for another provider sign-in', () => {
  it('gives it the new address with no provider linked, and tells both addresses of each change, as done by whoever runs root', async () => {
    const { db, prepare, events } = await set();
    expect(await prepare('ann', ' New@Example.com ')).toBe('new@example.com');
    const readied = await db.accounts.getUserById('ann');
    expect(readied).toMatchObject({ email: 'new@example.com', emailVerified: true });
    expect(readied?.signInLinks).toBeUndefined();
    expect(await events()).toEqual(expect.arrayContaining([
      { kind: 'email-changed', by: 'operator', emails: { was: 'ann@example.com', now: 'new@example.com' } },
      { kind: 'provider-unlinked', by: 'operator', provider: 'accounts.google.com' },
      { kind: 'provider-unlinked', by: 'operator', provider: 'github.com' },
    ]));
    expect(await events()).toHaveLength(3);
    expect((await db.accounts.securityMails()).filter((mail) => mail.event.kind === 'email-changed').map((mail) => mail.to).sort()).toEqual(['ann@example.com', 'new@example.com']);
  });

  it('changes nothing when it cannot all be written down, so running it again tells of all of it', async () => {
    const { db, prepare, events } = await set();
    const add = vi.spyOn(db.accounts, 'addSecurityEvent').mockImplementationOnce(async () => undefined).mockImplementationOnce(async () => { throw new Error('the store refused the write'); });
    await expect(prepare('ann', 'new@example.com')).rejects.toThrow('the store refused the write');
    add.mockRestore();
    expect(await db.accounts.getUserById('ann')).toMatchObject({ email: 'ann@example.com', signInLinks: [{ subject: '1' }, { subject: '2' }] });
    expect(await events()).toEqual([]);
    await prepare('ann', 'new@example.com');
    expect(await events()).toHaveLength(3);
  });

  it('tells nothing of an account that already was as asked', async () => {
    const { db, prepare } = await set();
    expect(await prepare('bo', 'bo@example.com')).toBe('bo@example.com');
    expect(await db.accounts.securityMails()).toEqual([]);
  });

  it('refuses a malformed address, an account that is not there and another account\'s address, changing nothing', async () => {
    const { db, prepare, events } = await set();
    await expect(prepare('ann', 'nonsense')).rejects.toThrow('nonsense: ');
    await expect(prepare('eve', 'eve@example.com')).rejects.toThrow('there is no account eve in this database');
    await expect(prepare('ann', 'bo@example.com')).rejects.toThrow('bo@example.com is already the address of another account (bo)');
    expect((await db.accounts.getUserById('ann'))?.email).toBe('ann@example.com');
    expect(await events()).toEqual([]);
  });
});
