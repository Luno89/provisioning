import { describe, expect, it } from 'vitest';
import type { Db } from 'mongodb';
import { engineStoreContract } from './testing/store-contract.js';
import { MemoryEngineStore } from './testing/memory-store.js';
import { MongoEngineStore } from './store.js';
import type { DefinitionVersion } from './lib/definition-versions.js';
import { keptInTheFake, watchedCollection } from '../platform/testing/watched-collection.js';

engineStoreContract(async () => new MemoryEngineStore());

describe('following the versions people save, as Mongo hands them over', () => {
  it('hands over every version written, as it is kept and without Mongo\'s own key', async () => {
    await keptInTheFake('definitionVersions');
    const { collection, streams, opened } = watchedCollection('definitionVersions');
    const heard: DefinitionVersion[] = [];
    const asked: string[] = [];
    const watching = new MongoEngineStore(() => ({ collection: (name: string) => { asked.push(name); return collection; } }) as unknown as Db).watchDefinitionVersions((version) => heard.push(version));
    const version = { ownerId: 'ann', kind: 'agent', id: 'digger', number: 2, name: 'n', at: 'then', by: { kind: 'person', id: 'ann' }, changed: [] };
    streams[0]!.emit('change', { operationType: 'insert', fullDocument: { _id: 'ann:agent:digger:2', ...version } });
    expect(heard).toEqual([version]);
    expect(opened).toEqual([{ pipeline: [{ $match: { operationType: { $in: ['insert', 'update', 'replace'] } } }], options: { fullDocument: 'required' } }]);
    expect(new Set(asked)).toEqual(new Set(['definitionVersions']));
    await watching.close();
    expect(streams[0]!.closed).toBe(1);
  });
});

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
