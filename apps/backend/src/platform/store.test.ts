import { describe, expect, it } from 'vitest';
import { platformStoreContract } from './testing/store-contract.js';
import { MemoryPlatformStore } from './testing/memory-store.js';
import type { Db } from 'mongodb';
import { dependencyStateFrom, MongoPlatformStore } from './store.js';
import { watchedRead } from './testing/next-crash.js';

platformStoreContract(async () => new MemoryPlatformStore());

describe('a recorded dependency state read back', () => {
  it('keeps a dependency refused for good, with when and why', () => {
    const row = { process: 'backend', dependency: 'root', state: 'refused', since: '2026-11-08T10:00:00.000Z', reason: 'it refused the request (400)', at: '2026-11-08T10:00:00.000Z' };
    expect(dependencyStateFrom(row)).toEqual(row);
  });
});

describe('the browser sessions a Koala keeps in Mongo', () => {
  const held = { _id: 'b1', session: { cookie: { originalMaxAge: 60_000 }, person: { sub: 'ann' } }, expires: new Date(Date.now() + 60_000) };
  const database = (name: string) => {
    const collection = { findOne: async () => held, createIndex: async () => 'expires_1' };
    const client = { db: () => ({ collection: () => collection }) };
    return { client, databaseName: name } as unknown as Db;
  };

  it('keeps one session store per database, and a new one once the database is another', () => {
    let db = database('koala');
    const store = new MongoPlatformStore(() => db);
    const first = store.browserSessions();
    expect(store.browserSessions()).toBe(first);
    db = database('koala-again');
    expect(store.browserSessions()).not.toBe(first);
  });

  it('answers a read once, and crashes with the cause when what it hands the session to throws', async () => {
    const store = new MongoPlatformStore(() => database('koala'));
    const read = watchedRead(new Error('the socket request it was read for failed after it was answered'));
    store.browserSessions().get('b1', read.callback);
    expect(await read.outcome).toMatchObject({ crashed: { message: 'what a session was read for failed after the session store answered', cause: { message: 'the socket request it was read for failed after it was answered' } } });
    await new Promise((settle) => setImmediate(settle));
    expect(read.answers).toHaveLength(1);
    expect(read.answers[0]).toMatchObject({ person: { sub: 'ann' } });
  });
});
