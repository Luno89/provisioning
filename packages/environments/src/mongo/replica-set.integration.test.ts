import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { removeSteps, runSteps, type ServiceContext } from '@koala/provision';
import { memoryReporter } from '@koala/provision/testing';
import type { MongoClient } from 'mongodb';
import { testMongoPlace } from '../../testing/mongo-place.js';
import { mongoClientFor } from './client.js';
import { mongoProcess, mongoProcessStep, type MongoPlace, type MongoProcessOptions } from './mongo.js';
import { ensureReplicaSet, REPLICA_SET_NEEDED } from './replica-set.js';

const ctx: ServiceContext = {};
const clients: MongoClient[] = [];
const removals: Array<() => Promise<void>> = [];
const folders: string[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close();
  for (const remove of removals.splice(0)) await remove();
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

async function placed(): Promise<MongoPlace> {
  const folder = await mkdtemp(join(tmpdir(), 'koala-replica-set-'));
  folders.push(folder);
  return testMongoPlace(join(folder, 'mongo'));
}

async function notSetUp(place: MongoPlace, options: MongoProcessOptions = {}): Promise<string> {
  const mongo = mongoProcess(place, options);
  removals.push(() => mongo.remove(ctx, { line: () => undefined }));
  await mongo.start(ctx, { line: () => undefined });
  return mongo.uri();
}

async function connected(uri: string): Promise<MongoClient> {
  const client = mongoClientFor(uri);
  clients.push(client);
  return client.connect();
}

describe('a Mongo Koala follows changes on', () => {
  it('is made a replica set by its setup, even when two setups ask at once, and then serves change streams', async () => {
    const uri = await notSetUp(await placed(), { replSet: 'koala' });
    const [first, second] = await Promise.all([connected(uri), connected(uri)]);

    await Promise.all([ensureReplicaSet(first), ensureReplicaSet(second)]);

    const hello = await first.db('admin').command({ hello: 1 });
    expect(hello).toMatchObject({ setName: 'koala', isWritablePrimary: true });
    const records = first.db('koala').collection('deployments');
    const stream = records.watch();
    const changed = stream.next();
    await second.db('koala').collection('deployments').insertOne({ _id: 'shop' as never, status: 'deploying' });
    expect(await changed).toMatchObject({ operationType: 'insert', documentKey: { _id: 'shop' } });
    await stream.close();
  });

  it('is refused, saying how to start it, when it runs on its own', async () => {
    const uri = await notSetUp(await placed(), { standalone: true });

    await expect(ensureReplicaSet(await connected(uri))).rejects.toThrow(REPLICA_SET_NEEDED);
  });

  it('is left as it is once it is one', async () => {
    const place = await placed();
    const step = mongoProcessStep(mongoProcess(place));
    removals.push(() => removeSteps([step], ctx, memoryReporter()));
    await runSteps([step], ctx, memoryReporter());
    const client = await connected(mongoProcess(place).uri());

    await ensureReplicaSet(client);

    expect(await client.db('admin').command({ hello: 1 })).toMatchObject({ setName: 'rs0', isWritablePrimary: true });
  });
});
