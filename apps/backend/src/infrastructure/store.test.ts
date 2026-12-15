import { EventEmitter } from 'node:events';
import type { Db } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { loadKey } from '../platform/lib/keys.js';
import type { ClusterMetadata } from '../platform/lib/types.js';
import { MongoInfrastructureStore } from './store.js';
import { infrastructureStoreContract } from './testing/store-contract.js';
import { MemoryInfrastructureStore } from './testing/memory-store.js';

infrastructureStoreContract(async () => new MemoryInfrastructureStore());

function mongoOf(dbName: string) {
  const streams = new Map<string, EventEmitter>();
  const collection = (name: string) => ({
    collectionName: name,
    dbName,
    createIndex: async () => 'index',
    dropIndex: async () => undefined,
    watch: () => {
      const stream = Object.assign(new EventEmitter(), { close: async () => undefined });
      streams.set(name, stream);
      return stream;
    },
  });
  const db = {
    databaseName: dbName,
    listCollections: () => ({ toArray: async () => [] }),
    createCollection: async () => undefined,
    command: async () => ({ ok: 1 }),
    collection,
  } as unknown as Db;
  return { db, streams };
}

describe('the infrastructure records in Mongo, followed as they are written', () => {
  it('hears a machine\'s cluster written after its own setup, as the record it keeps, GPUs and all', async () => {
    const { db, streams } = mongoOf(`clusters-${Math.random().toString(36).slice(2, 8)}`);
    const store = new MongoInfrastructureStore(() => db, loadKey({ DATA_KEY: 'k'.repeat(64) }, 'data'));
    await store.ensureIndexes();
    const heard: ClusterMetadata[] = [];
    const watching = store.watchClusters((cluster) => heard.push(cluster));
    const gpus = [{ vendor: 'nvidia' as const, model: 'NVIDIA GeForce RTX 4090', memoryMiB: 24564, resource: 'nvidia.com/gpu', count: 1, runtime: true }];

    streams.get('clusters')!.emit('resumeTokenChanged', { _data: 't1' });
    await watching.ready;
    streams.get('clusters')!.emit('change', { operationType: 'update', fullDocument: { _id: 'machine-desk', name: 'desk', machineId: 'desk', gpus } });
    await watching.close();

    expect(heard).toEqual([{ id: 'machine-desk', name: 'desk', machineId: 'desk', gpus }]);
  });
});
