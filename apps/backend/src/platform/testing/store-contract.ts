import { describe, expect, it } from 'vitest';
import type { LockoutRule } from '../lib/http-limits.js';
import type { PlatformStore } from '../store.js';
import { watchedRead } from './next-crash.js';

const T = Date.now();
const RULE: LockoutRule = { after: 3, windowMs: 60_000, forMs: 120_000 };

export function platformStoreContract(make: () => Promise<PlatformStore>): void {
  describe('the state of the dependencies each process uses', () => {
    it('keeps one row per process and dependency, the last written', async () => {
      const store = await make();
      await store.saveDependencyState({ process: 'worker-engine', dependency: 'gitea', state: 'down', since: '2026-11-08T10:00:00.000Z', reason: 'it refused the connection (ECONNREFUSED)', at: '2026-11-08T10:00:00.000Z' });
      await store.saveDependencyState({ process: 'worker-cluster', dependency: 'gitea', state: 'answering', at: '2026-11-08T10:00:01.000Z' });
      await store.saveDependencyState({ process: 'worker-engine', dependency: 'gitea', state: 'answering', at: '2026-11-08T10:05:00.000Z' });
      const rows = [...await store.dependencyStates()].sort((a, b) => a.process.localeCompare(b.process));
      expect(rows).toEqual([
        { process: 'worker-cluster', dependency: 'gitea', state: 'answering', at: '2026-11-08T10:00:01.000Z' },
        { process: 'worker-engine', dependency: 'gitea', state: 'answering', at: '2026-11-08T10:05:00.000Z' },
      ]);
    });

    it('gives back a down row with when it went down and why', async () => {
      const store = await make();
      await store.saveDependencyState({ process: 'worker-host', dependency: 'searxng', state: 'down', since: '2026-11-08T10:00:00.000Z', reason: 'it answered 503', at: '2026-11-08T10:00:00.000Z' });
      expect(await store.dependencyStates()).toEqual([{ process: 'worker-host', dependency: 'searxng', state: 'down', since: '2026-11-08T10:00:00.000Z', reason: 'it answered 503', at: '2026-11-08T10:00:00.000Z' }]);
    });
  });

  describe('migrations that have run', () => {
    it('knows a migration only once it is recorded, and records it by its name', async () => {
      const store = await make();
      expect(await store.hasMigration('tidy-things')).toBe(false);
      await store.recordMigration({ name: 'tidy-things', at: '2026-10-01T00:00:00.000Z', result: { moved: 3 } });
      expect(await store.hasMigration('tidy-things')).toBe(true);
      expect(await store.hasMigration('other-thing')).toBe(false);
    });

    it('records a migration again without making a second one', async () => {
      const store = await make();
      await store.recordMigration({ name: 'tidy-things', at: '2026-10-01T00:00:00.000Z', result: { moved: 3 } });
      await store.recordMigration({ name: 'tidy-things', at: '2026-10-02T00:00:00.000Z', result: { moved: 0 } });
      expect(await store.hasMigration('tidy-things')).toBe(true);
    });
  });

  describe('browsers\' sessions', () => {
    const held = (sub: string, rootSid: string) => ({
      cookie: { originalMaxAge: 60_000, expires: new Date(Date.now() + 60_000).toISOString(), httpOnly: true, path: '/' },
      person: { sub, email: `${sub}@example.com`, claims: [{ role: 'person' }], sessionAt: 1, accessExp: 2, rootSid, tokens: { access: 'a', refresh: 'r', id: 'i' } },
    });
    const put = (store: PlatformStore, id: string, value: unknown) => new Promise<void>((resolve, reject) => { store.browserSessions().set(id, value as never, (err) => (err ? reject(err as Error) : resolve())); });
    const got = (store: PlatformStore, id: string) => new Promise<unknown>((resolve, reject) => { store.browserSessions().get(id, (err, value) => (err ? reject(err as Error) : resolve(value ?? undefined))); });

    it('keeps a session by its id alone and gives back what it holds', async () => {
      const store = await make();
      await put(store, 'b1', held('ann', 'root-1'));
      expect(await got(store, 'b1')).toMatchObject({ person: { sub: 'ann', rootSid: 'root-1', tokens: { refresh: 'r' } } });
      expect(await got(store, 'never-made')).toBeUndefined();
    });

    it('answers a session it is asked for once, and what it hands the session to throwing crashes the process with that cause', async () => {
      const store = await make();
      await put(store, 'b1', held('ann', 'root-1'));
      const read = watchedRead(new Error('the socket request it was read for failed after it was answered'));
      store.browserSessions().get('b1', read.callback);
      expect(await read.outcome).toMatchObject({ crashed: { message: 'what a session was read for failed after the session store answered', cause: { message: 'the socket request it was read for failed after it was answered' } } });
      await put(store, 'b2', held('bob', 'root-2'));
      expect(read.answers).toHaveLength(1);
      expect(read.answers[0]).toMatchObject({ person: { sub: 'ann' } });
    });

    it('ends every session of a person, or every session of one sign-in at root, and leaves the others alone', async () => {
      const store = await make();
      await put(store, 'b1', held('ann', 'root-1'));
      await put(store, 'b2', held('ann', 'root-2'));
      await put(store, 'b3', held('bob', 'root-3'));
      await put(store, 'b4', held('ann', 'root-1'));
      expect((await store.endBrowserSessions({ rootSid: 'root-1' })).sort()).toEqual(['b1', 'b4']);
      expect([await got(store, 'b1'), await got(store, 'b2')]).toEqual([undefined, expect.objectContaining({})]);
      expect(await store.endBrowserSessions({ sub: 'ann' })).toEqual(['b2']);
      expect(await got(store, 'b3')).toMatchObject({ person: { sub: 'bob' } });
      expect(await store.endBrowserSessions({ sub: 'nobody' })).toEqual([]);
    });

    it('finds every session of one person with where each signed in from, and nobody else\'s', async () => {
      const store = await make();
      const from = { address: '203.0.113.4', device: 'Firefox on Linux', at: 7 };
      await put(store, 'b1', { ...held('ann', 'root-1'), signedInFrom: from });
      await put(store, 'b2', held('ann', 'root-2'));
      await put(store, 'b3', { ...held('bob', 'root-3'), signedInFrom: from });
      const found = (await store.browserSessionsOf('ann')).sort((a, b) => a.id.localeCompare(b.id));
      expect(found).toEqual([
        { id: 'b1', held: { person: { sub: 'ann', rootSid: 'root-1' }, signedInFrom: from } },
        { id: 'b2', held: { person: { sub: 'ann', rootSid: 'root-2' } } },
      ]);
      expect(await store.browserSessionsOf('nobody')).toEqual([]);
    });

    it('ends every session of a person but the one they asked from, when they asked to stay signed in there', async () => {
      const store = await make();
      await put(store, 'r1', held('ann', 'root-1'));
      await put(store, 'r2', held('bob', 'root-2'));
      await put(store, 'b1', held('ann', 'root-3'));
      await put(store, 'b2', held('ann', 'root-4'));
      expect((await store.endBrowserSessions({ sub: 'ann', except: 'b1' })).sort()).toEqual(['b2', 'r1']);
      expect(await got(store, 'b1')).toMatchObject({ person: { sub: 'ann' } });
      expect(await got(store, 'r2')).toMatchObject({ person: { sub: 'bob' } });
    });

    it('ends only the sessions of a person that began by a moment, counting one that does not say when it began as begun before it', async () => {
      const store = await make();
      const begun = (sub: string, begunAt: number) => ({ ...held(sub, 'root-1'), person: { ...held(sub, 'root-1').person, begunAt } });
      await put(store, 'older', begun('ann', 1_000));
      await put(store, 'then', begun('ann', 2_000));
      await put(store, 'since', begun('ann', 2_001));
      await put(store, 'unsaid', held('ann', 'root-1'));
      await put(store, 'bobs', begun('bob', 1_000));
      expect((await store.endBrowserSessions({ sub: 'ann', begunBy: 2_000 })).sort()).toEqual(['older', 'then', 'unsaid']);
      expect(await got(store, 'since')).toMatchObject({ person: { sub: 'ann' } });
      expect(await got(store, 'bobs')).toMatchObject({ person: { sub: 'bob' } });
    });

    it('lets one holder at a time renew a session, only from the refresh token the session holds', async () => {
      const store = await make();
      await put(store, 'b1', held('ann', 'root-1'));
      expect(await store.claimSessionRenewal('b1', 'spent-elsewhere', 'here')).toBe(false);
      expect(await store.claimSessionRenewal('b1', 'r', 'here')).toBe(true);
      expect(await store.claimSessionRenewal('b1', 'r', 'there')).toBe(false);
      expect(await store.claimSessionRenewal('never-made', 'r', 'there')).toBe(false);
      expect(await store.renewingOf('b1')).toMatchObject({ person: { sub: 'ann', tokens: { refresh: 'r' } }, renewing: 'here' });
      expect(await store.renewingOf('never-made')).toBeUndefined();
      await put(store, 'b1', { ...held('ann', 'root-1'), signedInFrom: { device: 'Firefox on Linux', at: 3 } });
      expect(await store.renewingOf('b1')).toMatchObject({ renewing: 'here' });
      expect(await got(store, 'b1')).not.toHaveProperty('renewing');
    });

    it('keeps what the holder renewed and frees the session, and takes nothing from a holder that does not hold it', async () => {
      const store = await make();
      await put(store, 'b1', held('ann', 'root-1'));
      await store.claimSessionRenewal('b1', 'r', 'here');
      const renewed = { ...held('ann', 'root-1').person, claims: [{ role: 'person' }, { role: 'collaborator', project: 'p2' }], tokens: { access: 'a2', refresh: 'r2', id: 'i2' } };
      await store.finishSessionRenewal('b1', 'there', { kept: false, person: { ...renewed, tokens: { access: 'x', refresh: 'x', id: 'x' } } as never });
      expect(await store.renewingOf('b1')).toMatchObject({ person: { tokens: { refresh: 'r' } }, renewing: 'here' });
      await store.finishSessionRenewal('b1', 'here', { kept: false, person: renewed as never });
      expect(await store.renewingOf('b1')).toEqual({ person: renewed });
      expect(await got(store, 'b1')).toMatchObject({ person: { tokens: { refresh: 'r2' } }, cookie: { path: '/' } });
      expect(await store.claimSessionRenewal('b1', 'r2', 'there')).toBe(true);
    });

    it('frees a session root could not renew, keeping its person, and ends one root refused', async () => {
      const store = await make();
      await put(store, 'b1', held('ann', 'root-1'));
      await put(store, 'b2', held('ann', 'root-2'));
      await store.claimSessionRenewal('b1', 'r', 'here');
      await store.claimSessionRenewal('b2', 'r', 'here');
      await store.finishSessionRenewal('b1', 'here', { kept: true });
      await store.finishSessionRenewal('b2', 'here', 'ended');
      expect(await store.renewingOf('b1')).toEqual({ person: held('ann', 'root-1').person });
      expect(await got(store, 'b2')).toBeUndefined();
    });
  });

  describe('failed sign-in attempts', () => {
    it('has no attempts for a key that never failed', async () => {
      const store = await make();
      expect(await store.attemptsOf('account:ann')).toBeUndefined();
    });

    it('counts the first failure with nothing before it', async () => {
      const store = await make();
      const result = await store.countFailure('account:ann', T, RULE);
      expect(result).toEqual({ before: undefined, after: { failures: [T] } });
      expect(await store.attemptsOf('account:ann')).toEqual({ failures: [T] });
    });

    it('adds each failure to those before it and says what stood before', async () => {
      const store = await make();
      await store.countFailure('account:ann', T, RULE);
      const second = await store.countFailure('account:ann', T + 10000, RULE);
      expect(second).toEqual({ before: { failures: [T] }, after: { failures: [T, T + 10000] } });
      const third = await store.countFailure('account:ann', T + 20000, RULE);
      expect(third.before).toEqual({ failures: [T, T + 10000] });
      expect(await store.attemptsOf('account:ann')).toEqual({ failures: [T, T + 10000, T + 20000] });
    });

    it('lets failures older than the window go, the one exactly a window old included', async () => {
      const store = await make();
      await store.countFailure('account:ann', T, RULE);
      await store.countFailure('account:ann', T + 30000, RULE);
      const result = await store.countFailure('account:ann', T + 60000, RULE);
      expect(result.before).toEqual({ failures: [T, T + 30000] });
      expect(result.after).toEqual({ failures: [T + 30000, T + 60000] });
      expect(await store.attemptsOf('account:ann')).toEqual({ failures: [T + 30000, T + 60000] });
    });

    it('shows what stood before as it was kept, before the old failures were let go', async () => {
      const store = await make();
      await store.countFailure('account:ann', T, RULE);
      const later = await store.countFailure('account:ann', T + 1000000, RULE);
      expect(later.before).toEqual({ failures: [T] });
      expect(later.after).toEqual({ failures: [T + 1000000] });
    });

    it('keeps each key\'s attempts apart, and forgets a key when cleared', async () => {
      const store = await make();
      await store.countFailure('account:ann', T, RULE);
      await store.countFailure('browser:ann:1', T + 1000, RULE);
      await store.clearAttempts('account:ann');
      expect(await store.attemptsOf('account:ann')).toBeUndefined();
      expect(await store.attemptsOf('browser:ann:1')).toEqual({ failures: [T + 1000] });
      await store.clearAttempts('never');
      const again = await store.countFailure('account:ann', T + 2000, RULE);
      expect(again.before).toBeUndefined();
    });

    it('counts failures that arrive together without losing one', async () => {
      const store = await make();
      await Promise.all([1, 2, 3, 4, 5].map((step) => store.countFailure('account:ann', T + step, RULE)));
      expect((await store.attemptsOf('account:ann'))?.failures.slice().sort((a, b) => a - b)).toEqual([T + 1, T + 2, T + 3, T + 4, T + 5]);
    });

    it('hands back a copy of the attempts', async () => {
      const store = await make();
      const counted = await store.countFailure('account:ann', T, RULE);
      counted.after.failures.push(5);
      const read = await store.attemptsOf('account:ann');
      read!.failures.push(7);
      expect(await store.attemptsOf('account:ann')).toEqual({ failures: [T] });
    });
  });
}
