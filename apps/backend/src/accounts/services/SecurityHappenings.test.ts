import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Reopening } from '../../platform/index.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { FROM_FIREFOX as FROM, personWith as person } from '../testing/security.js';
import { owedEventsIn } from './owed-events.js';
import { SecurityEvents } from './SecurityEvents.js';
import { SecurityHappenings } from './SecurityHappenings.js';

const NOW = '2026-12-29T14:03:00.000Z';

let scratch: string;
beforeEach(async () => { scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'happenings-')); });
afterEach(async () => { await fs.rm(scratch, { recursive: true, force: true }); });

async function set(folder = path.join(scratch, 'owed')) {
  const db = memoryDatabase();
  await db.accounts.saveUser(person('ann'));
  const failing = vi.spyOn(db.accounts, 'addSecurityEvent');
  const rounds: Array<() => void> = [];
  const again: Reopening = { seconds: 5, take: () => 5, atLeast: () => undefined, reset: () => undefined, after: async () => undefined, later: (run) => { rounds.push(run); return setTimeout(() => undefined, 0); } };
  const started = (owed = owedEventsIn(folder)) => new SecurityHappenings({ db, events: new SecurityEvents({ db }), owed, log: () => undefined, now: () => new Date(NOW), again });
  const kinds = async () => (await db.accounts.securityEventsOf('ann', { limit: 10 })).map((event) => event.kind);
  const nextRound = async (happenings: SecurityHappenings) => { rounds.shift()!(); await happenings.settled(); };
  return { db, failing, folder, started, rounds, kinds, nextRound, onDisk: () => fs.readdir(folder) };
}

const refuse = (why: string) => async () => { throw new Error(why); };

describe('something that already happened to an account', () => {
  it('is written down with its email at once while the store answers, leaving nothing owed', async () => {
    const { db, started, kinds, rounds } = await set();
    const happenings = started();
    await happenings.happened({ ownerId: 'ann', kind: 'password-locked', ...FROM });
    expect(await kinds()).toEqual(['password-locked']);
    expect(await db.accounts.securityMails()).toHaveLength(1);
    expect(await happenings.unrecorded()).toEqual([]);
    expect(rounds).toHaveLength(0);
  });

  it('is kept and shown to the operator when it cannot be written down, and written down with its email once it can, as of when it happened', async () => {
    const { db, failing, started, kinds, nextRound, onDisk } = await set();
    const happenings = started();
    failing.mockImplementationOnce(refuse('the store refused the write')).mockImplementationOnce(refuse('it still does'));
    await happenings.happened({ ownerId: 'ann', kind: 'password-locked', ...FROM });
    expect(await kinds()).toEqual([]);
    expect(await db.accounts.securityMails()).toEqual([]);
    expect(await onDisk()).toHaveLength(1);
    const owed = { id: expect.any(String) as string, person: 'ann@example.com', subject: 'Your Koala account is locked to other browsers', at: NOW, attempts: 1, lastTriedAt: NOW, why: 'the store refused the write', alreadyMailed: false };
    expect(await happenings.unrecorded()).toEqual([owed]);
    await nextRound(happenings);
    expect(await happenings.unrecorded()).toEqual([{ ...owed, attempts: 2, why: 'it still does' }]);
    await nextRound(happenings);
    expect(await happenings.unrecorded()).toEqual([]);
    expect(await onDisk()).toEqual([]);
    expect(await db.accounts.securityEventsOf('ann', { limit: 10 })).toEqual([expect.objectContaining({ kind: 'password-locked', at: NOW, ...FROM })]);
    expect((await db.accounts.securityMails()).map((mail) => mail.to)).toEqual(['ann@example.com']);
  });

  it('outlives a restart: the next start writes down what the last one could not, once', async () => {
    const { db, failing, started, kinds, onDisk } = await set();
    failing.mockImplementationOnce(refuse('the store refused the write'));
    const before = started();
    await before.happened({ ownerId: 'ann', kind: 'codes-locked', ...FROM });
    before.close();
    const after = started();
    await after.start();
    await after.settled();
    expect(await kinds()).toEqual(['codes-locked']);
    expect(await onDisk()).toEqual([]);
    expect(await db.accounts.securityMails()).toHaveLength(1);
  });

  it('is not written a second time when only taking it off the disk failed', async () => {
    const { db, failing, folder, started, kinds, nextRound } = await set();
    failing.mockImplementationOnce(refuse('the store refused the write'));
    const owed = owedEventsIn(folder);
    const happenings = started({ ...owed, drop: vi.fn(owed.drop).mockImplementationOnce(refuse('the disk is read-only')) });
    await happenings.happened({ ownerId: 'ann', kind: 'password-locked' });
    await nextRound(happenings);
    expect(await happenings.unrecorded()).toEqual([expect.objectContaining({ why: 'the disk is read-only' })]);
    await nextRound(happenings);
    expect(await happenings.unrecorded()).toEqual([]);
    expect(await kinds()).toEqual(['password-locked']);
    expect(await db.accounts.securityMails()).toHaveLength(1);
  });

  it('still waits in memory when the disk cannot keep it either, and says that a restart would lose it until the disk can', async () => {
    const blocked = path.join(scratch, 'a-file');
    await fs.writeFile(blocked, '');
    const { failing, started, kinds, nextRound, onDisk } = await set(path.join(blocked, 'owed'));
    failing.mockImplementationOnce(refuse('the store refused the write')).mockImplementationOnce(refuse('it still does'));
    const happenings = started();
    await happenings.happened({ ownerId: 'ann', kind: 'password-locked' });
    expect(await happenings.unrecorded()).toEqual([expect.objectContaining({ why: 'the store refused the write', lostOnRestart: expect.stringContaining('ENOTDIR') as string })]);
    await fs.rm(blocked);
    await nextRound(happenings);
    expect((await happenings.unrecorded())[0]).not.toHaveProperty('lostOnRestart');
    expect(await onDisk()).toHaveLength(1);
    await nextRound(happenings);
    expect(await kinds()).toEqual(['password-locked']);
  });

  it('sends no second email about what another one already told', async () => {
    const { db, failing, started, kinds, nextRound } = await set();
    const happenings = started();
    await happenings.happened({ ownerId: 'ann', kind: 'password-reset-asked' }, { alreadyMailed: true });
    failing.mockImplementationOnce(refuse('the store refused the write'));
    await happenings.happened({ ownerId: 'ann', kind: 'password-reset-asked' }, { alreadyMailed: true });
    await nextRound(happenings);
    expect(await kinds()).toEqual(['password-reset-asked', 'password-reset-asked']);
    expect(await db.accounts.securityMails()).toEqual([]);
  });

  it('goes with an account that was removed meanwhile', async () => {
    const { db, failing, started, nextRound, onDisk } = await set();
    failing.mockImplementationOnce(refuse('the store refused the write'));
    const happenings = started();
    await happenings.happened({ ownerId: 'ann', kind: 'password-locked' });
    await db.accounts.deleteUser('ann');
    await nextRound(happenings);
    expect(await happenings.unrecorded()).toEqual([]);
    expect(await onDisk()).toEqual([]);
    expect(await db.accounts.securityEventsOf('ann', { limit: 10 })).toEqual([]);
  });

  it('is retried by one round at a time, however many wait', async () => {
    const { failing, started, kinds, rounds, nextRound } = await set();
    failing.mockImplementationOnce(refuse('no')).mockImplementationOnce(refuse('no'));
    const happenings = started();
    await happenings.happened({ ownerId: 'ann', kind: 'password-locked' });
    await happenings.happened({ ownerId: 'ann', kind: 'codes-locked' });
    expect(rounds).toHaveLength(1);
    await nextRound(happenings);
    expect((await kinds()).sort()).toEqual(['codes-locked', 'password-locked']);
    expect(rounds).toHaveLength(0);
  });
});

describe('the events kept on root\'s disk', () => {
  const owed = (id: string) => ({ event: { id, ownerId: 'ann', kind: 'password-locked' as const, at: NOW, ...FROM }, alreadyMailed: false, attempts: 1, lastTriedAt: NOW, why: 'no' });

  it('are read back whole, only this process\'s user may read them, and one half written is not taken for one', async () => {
    const folder = path.join(scratch, 'owed');
    const kept = owedEventsIn(folder);
    expect(await kept.all()).toEqual([]);
    await kept.keep(owed('e1'));
    await kept.keep(owed('e2'));
    await fs.writeFile(path.join(folder, 'e3.json.part'), '{"event":');
    expect((await kept.all()).map((one) => one.event.id).sort()).toEqual(['e1', 'e2']);
    expect((await kept.all()).find((one) => one.event.id === 'e1')).toEqual(owed('e1'));
    expect((await fs.stat(path.join(folder, 'e1.json'))).mode & 0o777).toBe(0o600);
    expect((await fs.stat(folder)).mode & 0o777).toBe(0o700);
    await kept.drop('e1');
    expect((await kept.all()).map((one) => one.event.id)).toEqual(['e2']);
  });

  it('say so when they cannot be read, rather than passing for none', async () => {
    const file = path.join(scratch, 'a-file');
    await fs.writeFile(file, '');
    await expect(owedEventsIn(file).all()).rejects.toThrow('ENOTDIR');
  });
});
