import { EventEmitter } from 'node:events';
import type { MongoClient } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { REPLICA_SET_NEEDED, replicaSetConfig, untilMongoSetUp } from './replica-set.js';

function mongoAnswering(hello: Record<string, unknown>) {
  const asked: string[] = [];
  const client = Object.assign(new EventEmitter(), {
    db: () => ({ command: async (command: Record<string, unknown>) => { asked.push(Object.keys(command)[0]!); return hello; } }),
  });
  const becomes = (type: string) => client.emit('serverDescriptionChanged', { newDescription: { type } });
  return { client: client as unknown as MongoClient, asked, becomes };
}

describe('a process waiting for Mongo to be set up, which one owner does', () => {
  it('goes on at once when Mongo is a replica set with a primary', async () => {
    const mongo = mongoAnswering({ setName: 'rs0', isWritablePrimary: true });
    const said: string[] = [];
    await untilMongoSetUp(mongo.client, (line) => said.push(line));
    expect(said).toEqual([]);
  });

  it('waits, saying so and starting nothing itself, until its owner has made it a replica set with a primary', async () => {
    const mongo = mongoAnswering({ isreplicaset: true });
    const said: string[] = [];
    let done = false;
    const waiting = untilMongoSetUp(mongo.client, (line) => said.push(line)).then(() => { done = true; });
    await new Promise((settled) => setImmediate(settled));
    expect(said).toEqual(['waiting for Mongo\'s setup to make it a replica set with a primary']);
    mongo.becomes('RSSecondary');
    await new Promise((settled) => setImmediate(settled));
    expect(done).toBe(false);
    mongo.becomes('RSPrimary');
    await waiting;
    expect(mongo.asked).toEqual(['hello']);
  });

  it('is refused, saying how to start it, when Mongo runs on its own', async () => {
    const mongo = mongoAnswering({ isWritablePrimary: true });
    await expect(untilMongoSetUp(mongo.client, () => undefined)).rejects.toThrow(REPLICA_SET_NEEDED);
  });
});

describe('the replica set Mongo is made, named by how mongod was started', () => {
  it('takes the set\'s name and this member\'s address from mongod\'s own command line, whatever the name is', () => {
    expect(replicaSetConfig({ parsed: { replication: { replSetName: 'koala' }, net: { port: 27555 } } })).toEqual({ _id: 'koala', members: [{ _id: 0, host: '127.0.0.1:27555' }] });
    expect(replicaSetConfig({ parsed: { replication: { replSet: 'other' } } })).toEqual({ _id: 'other', members: [{ _id: 0, host: '127.0.0.1:27017' }] });
  });

  it('refuses a mongod started with no set, saying how to start it', () => {
    expect(() => replicaSetConfig({ parsed: { net: { port: 27017 } } })).toThrow(REPLICA_SET_NEEDED);
  });
});
