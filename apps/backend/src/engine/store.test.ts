import { describe, expect, it } from 'vitest';
import type { Db } from 'mongodb';
import { engineStoreContract } from './testing/store-contract.js';
import { MemoryEngineStore } from './testing/memory-store.js';
import { MongoEngineStore } from './store.js';

engineStoreContract(async () => new MemoryEngineStore());

describe('when a run family was last read, as Mongo is asked to keep it', () => {
  it('writes it as a date, so the index that forgets families nobody read for a while can expire them, and hands it back as an ISO string', async () => {
    const at = '2026-10-29T10:00:00.000Z';
    const stored = { _id: 'grant-1', ownerId: 'owner', fpKey: 'k', runs: ['run-1'], classes: [], private: [], outside: [], hosts: [], lastReadAt: new Date(at) };
    const written: unknown[] = [];
    const runReads = {
      findOneAndUpdate: async (_filter: unknown, update: unknown) => { written.push(update); return stored; },
      updateOne: async (_filter: unknown, update: unknown) => { written.push(update); return { matchedCount: 1 }; },
      find: () => ({ toArray: async () => [stored] }),
    };
    const store = new MongoEngineStore(() => ({ collection: () => runReads }) as unknown as Db);

    const opened = await store.openRunReads('grant-1', 'owner', 'run-1', 'k', at);
    await store.addRunReads('grant-1', { classes: [], private: [], outside: [], hosts: ['attacker.example'] }, at);

    expect(written.map((update) => (update as { $set: { lastReadAt: unknown } }).$set.lastReadAt)).toEqual([new Date(at), new Date(at)]);
    expect(opened.lastReadAt).toBe(at);
    expect((await store.getRunReadsOfRuns(['run-1']))[0]?.lastReadAt).toBe(at);
  });
});
