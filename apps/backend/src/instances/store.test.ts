import { EventEmitter } from 'node:events';
import type { Db } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { keepWrittenDocuments } from '../platform/lib/change-streams.js';
import { MongoInstancesStore } from './store.js';
import { instancesStoreContract } from './testing/store-contract.js';
import { MemoryInstancesStore } from './testing/memory-store.js';

instancesStoreContract(async () => new MemoryInstancesStore());

describe('following the accounts in apps still owed something, as Mongo is asked for them', () => {
  it('asks only for accounts to admit or with work owed that has not failed, and names the app each written one is in', async () => {
    const stream = Object.assign(new EventEmitter(), { close: async () => undefined });
    const asked: Array<{ collection: string; pipeline: unknown }> = [];
    const db = {
      databaseName: 'accounts-in-apps',
      listCollections: () => ({ toArray: async () => [{ name: 'appAccounts' }] }),
      command: async () => ({ ok: 1 }),
      collection: (collectionName: string) => ({
        collectionName, dbName: 'accounts-in-apps',
        watch: (pipeline: unknown) => { asked.push({ collection: collectionName, pipeline }); return stream; },
      }),
    } as unknown as Db;
    await keepWrittenDocuments(db, ['appAccounts']);
    const heard: string[] = [];

    const watching = new MongoInstancesStore(() => db).watchAppAccounts((deploymentId) => heard.push(deploymentId));
    stream.emit('resumeTokenChanged', { _data: 't1' });
    await watching.ready;
    stream.emit('change', { operationType: 'insert', documentKey: { _id: 'photos:bo' }, fullDocument: { _id: 'photos:bo', deploymentId: 'photos', admitting: true, owed: {} } });
    stream.emit('change', { operationType: 'replace', documentKey: { _id: 'films:cy' }, fullDocument: { _id: 'films:cy', deploymentId: 'films', owed: { disable: 5 } } });
    await watching.close();

    expect(heard).toEqual(['photos', 'films']);
    expect(asked).toEqual([{ collection: 'appAccounts', pipeline: [{ $match: {
      operationType: { $in: ['insert', 'update', 'replace'] },
      'fullDocument.failed': { $exists: false },
      $or: [{ 'fullDocument.admitting': true }, { 'fullDocument.owed': { $ne: {} } }],
    } }] }]);
  });
});
