import type { AreaStore } from './lib/collection.js';
import type { Db } from 'mongodb';
import type { Store as SessionStore } from 'express-session';
import { MongoStore } from 'connect-mongo';
import { BROWSER_SESSION_SECONDS, type BrowserSessionsOf, heldOf, type HeldSession, type RenewingSession, type SessionRenewal } from './lib/browser-session.js';
import type { MigrationRecord } from './lib/migrations.js';
import { attemptsKeptUntil, type LockoutRule, type SignInAttempts } from './lib/http-limits.js';
import { isDependencyId, type DependencyStateRow } from './lib/dependencies.js';

const crashWith = (failure: Error): void => { setImmediate(() => { throw failure; }); };

export function answeringOnce<S extends SessionStore>(store: S): S {
  const read = store.get.bind(store);
  store.get = (sid, callback) => {
    let answered = false;
    read(sid, (err, value) => {
      if (answered) {
        crashWith(new Error('the session store answered a read a second time', { cause: err }));
        return;
      }
      answered = true;
      try {
        callback(err, value);
      } catch (thrown) {
        crashWith(new Error('what a session was read for failed after the session store answered', { cause: thrown }));
      }
    });
  };
  return store;
}

export interface PlatformStore extends AreaStore {
  hasMigration(name: string): Promise<boolean>;
  recordMigration(record: MigrationRecord): Promise<void>;
  dropFenceRecords(): Promise<Record<string, number>>;
  browserSessions(): SessionStore;
  endBrowserSessions(of: BrowserSessionsOf): Promise<string[]>;
  browserSessionsOf(sub: string): Promise<Array<{ id: string; held: HeldSession }>>;
  claimSessionRenewal(sid: string, refresh: string, holder: string): Promise<boolean>;
  renewingOf(sid: string): Promise<RenewingSession | undefined>;
  finishSessionRenewal(sid: string, holder: string, renewal: SessionRenewal): Promise<void>;
  attemptsOf(key: string): Promise<SignInAttempts | undefined>;
  countFailure(key: string, now: number, rule: LockoutRule): Promise<{ before: SignInAttempts | undefined; after: SignInAttempts }>;
  clearAttempts(key: string): Promise<void>;
  saveDependencyState(row: DependencyStateRow): Promise<void>;
  dependencyStates(): Promise<DependencyStateRow[]>;
}

const BROWSER_SESSIONS = 'browserSessions';

const PROCESSES: readonly string[] = ['backend', 'worker-host', 'worker-cluster', 'worker-engine'];

export function dependencyStateFrom(doc: Record<string, unknown>): DependencyStateRow | undefined {
  const { process, dependency, state, since, reason, at } = doc;
  if (typeof process !== 'string' || !PROCESSES.includes(process) || !isDependencyId(dependency)) return undefined;
  if ((state !== 'answering' && state !== 'down' && state !== 'refused') || typeof at !== 'string') return undefined;
  return {
    process: process as DependencyStateRow['process'],
    dependency,
    state,
    ...(typeof since === 'string' ? { since } : {}),
    ...(typeof reason === 'string' ? { reason } : {}),
    at,
  };
}

const FENCE_COLLECTIONS = ['fences', 'fenceAcks', 'koalaProcesses'] as const;

export class MongoPlatformStore implements PlatformStore {
  constructor(private readonly db: () => Db) {}

  private sessionStore: { db: Db; store: MongoStore } | undefined;

  browserSessions(): SessionStore {
    const db = this.db();
    if (this.sessionStore?.db !== db) {
      this.sessionStore = { db, store: answeringOnce(MongoStore.create({ client: db.client, dbName: db.databaseName, collectionName: BROWSER_SESSIONS, stringify: false, ttl: BROWSER_SESSION_SECONDS, autoRemove: 'native' })) };
    }
    return this.sessionStore.store;
  }

  async endBrowserSessions(of: BrowserSessionsOf): Promise<string[]> {
    const sessions = this.db().collection(BROWSER_SESSIONS);
    const filter = 'sub' in of ? {
      'session.person.sub': of.sub,
      ...(of.except ? { _id: { $ne: of.except as never } } : {}),
      ...(of.begunBy === undefined ? {} : { $or: [{ 'session.person.begunAt': { $exists: false } }, { 'session.person.begunAt': { $lte: of.begunBy } }] }),
    } : { 'session.person.rootSid': of.rootSid };
    const ids = (await sessions.find(filter, { projection: { _id: 1 } }).toArray()).map((doc) => String(doc._id));
    if (ids.length) await sessions.deleteMany({ _id: { $in: ids as never[] } });
    return ids;
  }

  async browserSessionsOf(sub: string): Promise<Array<{ id: string; held: HeldSession }>> {
    const found = await this.db().collection<{ _id: string; session: HeldSession }>(BROWSER_SESSIONS)
      .find(
        { 'session.person.sub': sub, $or: [{ expires: { $exists: false } }, { expires: { $gt: new Date() } }] },
        { projection: { _id: 1, 'session.person.sub': 1, 'session.person.rootSid': 1, 'session.signedInFrom': 1 } },
      ).toArray();
    return found.map((doc) => ({ id: String(doc._id), held: heldOf(doc.session) }));
  }

  async claimSessionRenewal(sid: string, refresh: string, holder: string): Promise<boolean> {
    const claimed = await this.db().collection(BROWSER_SESSIONS).updateOne(
      { _id: sid as never, 'session.person.tokens.refresh': refresh, renewing: { $exists: false } },
      { $set: { renewing: holder } },
    );
    return claimed.modifiedCount === 1;
  }

  async renewingOf(sid: string): Promise<RenewingSession | undefined> {
    const doc = await this.db().collection<{ _id: string; session: Pick<RenewingSession, 'person'>; renewing?: string }>(BROWSER_SESSIONS)
      .findOne({ _id: sid }, { projection: { 'session.person': 1, renewing: 1 } });
    if (!doc) return undefined;
    return { ...(doc.session.person ? { person: doc.session.person } : {}), ...(doc.renewing ? { renewing: doc.renewing } : {}) };
  }

  async finishSessionRenewal(sid: string, holder: string, renewal: SessionRenewal): Promise<void> {
    const sessions = this.db().collection(BROWSER_SESSIONS);
    const held = { _id: sid as never, renewing: holder };
    if (renewal === 'ended') await sessions.deleteOne(held);
    else if (renewal.kept) await sessions.updateOne(held, { $unset: { renewing: '' } });
    else await sessions.updateOne(held, { $set: { 'session.person': renewal.person }, $unset: { renewing: '' } });
  }

  private get dependencyStateRows() {
    return this.db().collection('dependencyStates');
  }

  private get signInAttempts() {
    return this.db().collection('signInAttempts');
  }

  async ensureIndexes(): Promise<void> {
    await this.signInAttempts.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  }

  async dropFenceRecords(): Promise<Record<string, number>> {
    const db = this.db();
    const there = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map((collection) => collection.name));
    const dropped: Record<string, number> = {};
    for (const name of FENCE_COLLECTIONS) {
      dropped[name] = there.has(name) ? await db.collection(name).countDocuments() : 0;
      if (there.has(name)) await db.collection(name).drop();
    }
    return dropped;
  }

  async hasMigration(name: string): Promise<boolean> {
    return Boolean(await this.db().collection('migrations').findOne({ _id: name as never }));
  }

  async recordMigration(record: MigrationRecord): Promise<void> {
    const { name, ...rest } = record;
    await this.db().collection('migrations').replaceOne({ _id: name as never }, rest, { upsert: true });
  }

  async attemptsOf(key: string): Promise<SignInAttempts | undefined> {
    const doc = await this.signInAttempts.findOne({ _id: key as never });
    return doc ? { failures: (doc.failures as number[]) ?? [] } : undefined;
  }

  async countFailure(key: string, now: number, rule: LockoutRule): Promise<{ before: SignInAttempts | undefined; after: SignInAttempts }> {
    try {
      return await this.failureCounted(key, now, rule);
    } catch (err) {
      if ((err as { code?: number }).code !== 11000) throw err;
      return this.failureCounted(key, now, rule);
    }
  }

  private async failureCounted(key: string, now: number, rule: LockoutRule): Promise<{ before: SignInAttempts | undefined; after: SignInAttempts }> {
    const previous = await this.signInAttempts.findOneAndUpdate(
      { _id: key as never },
      [{
        $set: {
          failures: { $concatArrays: [{ $filter: { input: { $ifNull: ['$failures', []] }, cond: { $gt: ['$$this', now - rule.windowMs] } } }, [now]] },
          expiresAt: new Date(attemptsKeptUntil({ failures: [now] }, rule)),
        },
      }],
      { upsert: true, returnDocument: 'before' },
    );
    const before = previous ? { failures: (previous.failures as number[]) ?? [] } : undefined;
    const after = { failures: [...(before?.failures ?? []).filter((at) => at > now - rule.windowMs), now] };
    return { before, after };
  }

  async clearAttempts(key: string): Promise<void> {
    await this.signInAttempts.deleteOne({ _id: key as never });
  }

  async saveDependencyState(row: DependencyStateRow): Promise<void> {
    const { process, dependency, state, since, reason, at } = row;
    await this.dependencyStateRows.replaceOne(
      { _id: `${process}:${dependency}` as never },
      { process, dependency, state, at, ...(since ? { since } : {}), ...(reason ? { reason } : {}) },
      { upsert: true },
    );
  }

  async dependencyStates(): Promise<DependencyStateRow[]> {
    const docs = await this.dependencyStateRows.find({}).toArray();
    return docs.map((doc) => dependencyStateFrom(doc)).filter((row): row is DependencyStateRow => row !== undefined);
  }
}
