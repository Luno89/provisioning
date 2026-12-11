import type { Db } from 'mongodb';
import { beforeAll, describe, expect, it } from 'vitest';
import { emptiedEachTime, freshDb } from '../platform/lib/test-database.js';
import { READS_KEPT_DAYS } from './lib/poisoning.js';
import { MongoEngineStore } from './store.js';
import { engineStoreContract } from './testing/store-contract.js';

const fresh = await emptiedEachTime();

engineStoreContract(async () => (await fresh()).engine);

describe('a run family nobody read for a while is forgotten by Mongo', () => {
  let db: Db;
  let store: MongoEngineStore;

  beforeAll(async () => {
    db = await freshDb();
    store = new MongoEngineStore(() => db);
    await store.ensureIndexes();
  });

  it('keeps when a family was last read as a date under an index that expires it', async () => {
    const at = '2026-10-29T10:00:00.000Z';
    await store.openRunReads('family-1', 'owner-1', 'run-1', 'fp-1', at);
    await store.addRunReads('family-1', { classes: [], private: [], outside: [], hosts: ['attacker.example'] }, at);
    const raw = await db.collection('runReads').findOne({ _id: 'family-1' as never });
    expect(raw?.lastReadAt).toBeInstanceOf(Date);
    const ttl = (await db.collection('runReads').indexes()).filter((index) => index.expireAfterSeconds !== undefined);
    expect(ttl.map((index) => [Object.keys(index.key), index.expireAfterSeconds])).toEqual([[['lastReadAt'], READS_KEPT_DAYS * 24 * 60 * 60]]);
  });

  it('turns a last read kept as text into a date once, so families written before are forgotten too', async () => {
    await db.collection('runReads').insertOne({ _id: 'family-old' as never, ownerId: 'owner-1', fpKey: 'fp-1', runs: ['run-old'], classes: [], private: [], outside: [], hosts: [], lastReadAt: '2026-10-01T00:00:00.000Z' });
    expect(await store.dateRunReads()).toBe(1);
    expect((await db.collection('runReads').findOne({ _id: 'family-old' as never }))?.lastReadAt).toEqual(new Date('2026-10-01T00:00:00.000Z'));
    expect((await store.getRunReadsOfRuns(['run-old']))[0]?.lastReadAt).toBe('2026-10-01T00:00:00.000Z');
    expect(await store.dateRunReads()).toBe(0);
  });
});
