import type { Db } from 'mongodb';
import { beforeAll, describe, expect, it } from 'vitest';
import { emptiedEachTime, freshDb } from '../platform/lib/test-database.js';
import { MongoMachinesStore } from './store.js';
import { machinesStoreContract } from './testing/store-contract.js';

const fresh = await emptiedEachTime();

machinesStoreContract(async () => (await fresh()).machines);

describe('a join\'s record outlives its code once it has reported', () => {
  let db: Db;
  let store: MongoMachinesStore;

  beforeAll(async () => {
    db = await freshDb();
    store = new MongoMachinesStore(() => db);
  });

  it('moves a code made before joins reported onto the new expiry, so it still goes when its hour is up, and drops the old one', async () => {
    const codes = db.collection('machineJoinCodes');
    const expiresAt = new Date('2030-01-01T00:00:00.000Z');
    await codes.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    await codes.insertOne({ _id: 'old-hash' as never, ownerId: 'bo', expiresAt });
    await store.ensureIndexes();
    await store.ensureIndexes();
    expect(await store.getMachineJoin('old-hash')).toEqual({ hash: 'old-hash', id: 'old-hash', ownerId: 'bo', expiresAt: expiresAt.toISOString(), keptUntil: expiresAt.toISOString() });
    const ttl = (await codes.indexes()).filter((index) => index.expireAfterSeconds !== undefined).map((index) => Object.keys(index.key));
    expect(ttl).toEqual([['keptUntil']]);
  });
});

describe('waiting for a machine to go, on Mongo\'s change stream', () => {
  it('hears every machine removed the moment its wait says it is watching, by the watch itself', async () => {
    const store = (await fresh()).machines;
    const ids = ['desk', 'lap', 'tower'];
    for (const id of ids) await store.saveLocalAgentDevice({ id, ownerId: 'owner-1', name: id, rootDir: '/home/person/koala', createdAt: '2026-10-10T00:00:00.000Z' });
    const waits = ids.map((id) => store.watchDeviceGone(id, new AbortController().signal));
    await Promise.all(waits.map((wait) => wait.ready));
    for (const id of ids) await store.deleteLocalAgentDevice(id);
    expect(await Promise.all(waits.map((wait) => wait.gone))).toEqual(['removed', 'removed', 'removed']);
  });
});
