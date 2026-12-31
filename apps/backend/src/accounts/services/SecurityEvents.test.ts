import { describe, expect, it, vi } from 'vitest';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import type { Tx } from '../../platform/lib/transaction.js';
import type { NewSecurityEvent } from '../lib/security-events.js';
import { FROM_FIREFOX as FROM, personWith as person } from '../testing/security.js';
import { EVENTS_SHOWN, SecurityEvents } from './SecurityEvents.js';

async function set() {
  const db = memoryDatabase();
  for (const id of ['ann', 'bo', 'cy', 'dee']) await db.accounts.saveUser(person(id));
  let minute = 0;
  const events = new SecurityEvents({ db, now: () => new Date(Date.UTC(2026, 11, 29, 14, minute)) });
  return { db, events, at: (next: number) => { minute = next; } };
}

describe('writing down a security event', () => {
  it('keeps who, what, when and from where, and queues the email that tells the account\'s own person', async () => {
    const { db, events } = await set();
    await events.record({ ownerId: 'ann', kind: 'password-changed', ...FROM });
    const [event] = await db.accounts.securityEventsOf('ann', { limit: 10 });
    expect(event).toEqual({ id: event!.id, ownerId: 'ann', kind: 'password-changed', at: '2026-12-29T14:00:00.000Z', ...FROM });
    expect(await db.accounts.securityMails()).toEqual([{ id: `${event!.id}:0`, ownerId: 'ann', to: 'ann@example.com', event, attempts: 0, expiresAt: new Date('2027-12-29T14:00:00.000Z') }]);
  });

  it('queues a change of address to both addresses', async () => {
    const { db, events } = await set();
    await events.record({ ownerId: 'ann', kind: 'email-changed', by: 'operator', emails: { was: 'old@example.com', now: 'ann@example.com' } });
    expect((await db.accounts.securityMails()).map((mail) => mail.to)).toEqual(['old@example.com', 'ann@example.com']);
  });

  it('queues nothing for a sign-in from a browser already known', async () => {
    const { db, events } = await set();
    await events.record({ ownerId: 'ann', kind: 'signed-in', ...FROM });
    expect(await db.accounts.securityMails()).toEqual([]);
    expect(await db.accounts.securityEventsOf('ann', { limit: 10 })).toHaveLength(1);
  });

  it('makes the change and its events one: both are there, or neither when either fails', async () => {
    const { db, events } = await set();
    const renamed = (email: string) => (tx: Tx) => db.accounts.saveUser({ ...person('ann'), email }, tx);
    const told: NewSecurityEvent[] = [{ ownerId: 'ann', kind: 'password-changed' }, { ownerId: 'ann', kind: 'two-factor-off' }];
    const kept = async () => ({ email: (await db.accounts.getUserById('ann'))?.email, events: (await db.accounts.securityEventsOf('ann', { limit: 10 })).length, mails: (await db.accounts.securityMails()).map((mail) => mail.to) });
    const add = vi.spyOn(db.accounts, 'addSecurityEvent').mockImplementationOnce(async () => undefined).mockImplementationOnce(async () => { throw new Error('the store refused the write'); });
    await expect(events.record(told, renamed('new@example.com'))).rejects.toThrow('the store refused the write');
    expect(await kept()).toEqual({ email: 'ann@example.com', events: 0, mails: [] });
    add.mockRestore();
    await expect(events.record(told, async (tx) => { await renamed('new@example.com')(tx); throw new Error('the change failed'); })).rejects.toThrow('the change failed');
    expect(await kept()).toEqual({ email: 'ann@example.com', events: 0, mails: [] });
    expect(await events.record(told, renamed('new@example.com'))).toBe(true);
    expect(await kept()).toEqual({ email: 'new@example.com', events: 2, mails: ['new@example.com', 'new@example.com'] });
  });

  it('writes nothing of a change that says it changed nothing', async () => {
    const { db, events } = await set();
    expect(await events.record({ ownerId: 'ann', kind: 'password-reset' }, async () => false)).toBe(false);
    expect(await db.accounts.securityEventsOf('ann', { limit: 10 })).toEqual([]);
    expect(await db.accounts.securityMails()).toEqual([]);
  });
});

const NO_CLI: ReadonlySet<string> = new Set();

describe('reading security events', () => {
  it('shows a person their own and no one else\'s, a page at a time', async () => {
    const { events, at } = await set();
    for (let n = 0; n < EVENTS_SHOWN + 2; n += 1) {
      at(n);
      await events.record({ ownerId: 'ann', kind: 'signed-in', ...FROM });
    }
    await events.record({ ownerId: 'bo', kind: 'password-changed' });
    const first = await events.mine('ann', NO_CLI);
    expect(first.events).toHaveLength(EVENTS_SHOWN);
    expect(first.events.every((event) => event.kind === 'signed-in')).toBe(true);
    const second = await events.mine('ann', NO_CLI, first.older);
    expect(second.events).toHaveLength(2);
    expect(second.older).toBeUndefined();
    expect((await events.mine('cy', NO_CLI)).events).toEqual([]);
  });

  it('refuses a place in the list it never gave', async () => {
    const { events } = await set();
    await expect(events.mine('ann', NO_CLI, 'not-a-place')).rejects.toMatchObject({ status: 400 });
  });

  it('names whose Koala a sign-in was to, by their address today', async () => {
    const { events } = await set();
    await events.record({ ownerId: 'ann', kind: 'signed-in', newBrowser: true, koala: { instanceId: 'i1', ownerId: 'bo' }, ...FROM });
    expect((await events.mine('ann', NO_CLI)).events[0]).toMatchObject({ place: 'bo@example.com\'s Koala' });
  });

  it('says of each sign-in of the CLI whether it is still signed in, and finds the one a person names among their own alone', async () => {
    const { events, at } = await set();
    await events.record({ ownerId: 'ann', kind: 'signed-in', cli: { signIn: 'g1' }, ...FROM });
    at(1);
    await events.record({ ownerId: 'ann', kind: 'signed-in', cli: { signIn: 'g2', code: {} }, ...FROM });
    at(2);
    await events.record({ ownerId: 'ann', kind: 'signed-in', ...FROM });
    const shown = (await events.mine('ann', new Set(['g2']))).events;
    expect(shown.map((event) => event.cli)).toEqual([undefined, 'signed-in', 'ended']);
    expect(await Promise.all(shown.map((event) => events.cliSignInOf('ann', event.id)))).toEqual([undefined, 'g2', 'g1']);
    expect(await events.cliSignInOf('bo', shown[1]!.id)).toBeUndefined();
  });

  it('shows a Koala\'s owner the sign-ins to it of everyone it is or was shared with, marking who is no longer on it, and nothing else of theirs', async () => {
    const { db, events, at } = await set();
    const share = async (personId: string, instanceId: string) => {
      await db.accounts.saveInvite({ id: personId, codeHash: personId, createdBy: 'bo', createdAt: 't', email: `${personId}@example.com`, project: { instanceId, projectId: 'p1', name: 'P', role: 'collaborator' } });
      expect(await db.accounts.joinByInvite(personId, personId, 't')).toBe(true);
    };
    await share('ann', 'i1');
    await share('cy', 'i1');
    const on = (instanceId: string, app?: string) => ({ koala: { instanceId, ownerId: 'bo', ...(app ? { app } : {}) } });
    await events.record({ ownerId: 'ann', kind: 'signed-in', ...on('i1'), ...FROM });
    at(1);
    await events.record({ ownerId: 'ann', kind: 'signed-in', newBrowser: true, ...on('i1', 'Nextcloud'), ...FROM });
    await events.record({ ownerId: 'ann', kind: 'signed-in', ...on('i2'), ...FROM });
    await events.record({ ownerId: 'ann', kind: 'password-changed', ...FROM });
    at(2);
    await events.record({ ownerId: 'cy', kind: 'signed-in', ...on('i1'), ...FROM });
    await events.record({ ownerId: 'bo', kind: 'signed-in', ...on('i1'), ...FROM });
    await db.accounts.removeSharesOf('i1', 'cy');
    const seen = await events.collaboratorSignIns('i1');
    expect(seen.signIns.map(({ id: _id, ...rest }) => rest)).toEqual([
      { person: 'cy@example.com', at: '2026-12-29T14:02:00.000Z', noLongerHere: true, ...FROM },
      { person: 'ann@example.com', at: '2026-12-29T14:01:00.000Z', app: 'Nextcloud', newBrowser: true, ...FROM },
      { person: 'ann@example.com', at: '2026-12-29T14:00:00.000Z', ...FROM },
    ]);
    expect(seen.older).toBeUndefined();
  });
});
