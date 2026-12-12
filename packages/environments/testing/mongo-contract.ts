import { MongoServerError } from 'mongodb';
import { afterEach, describe, expect, it } from 'vitest';
import { REPLICA_SET_NEEDED, replicaSetConfig, type ReplicaSetClient, type ServerBecame } from '../src/mongo/replica-set.js';

export interface MongodUnderContract {
  port: number;
  client(): ReplicaSetClient & { close(): Promise<void> };
}

export type MongodStarting = (options: { replSet?: string }) => Promise<MongodUnderContract>;

async function refusal(asking: Promise<unknown>): Promise<unknown> {
  return asking.then(() => new Error('it answered where it was to refuse'), (refused: unknown) => refused);
}

const heardBecoming = (client: ReplicaSetClient, type: string): Promise<void> => new Promise((heard) => {
  const listener = (event: ServerBecame): void => {
    if (event.newDescription.type !== type) return;
    client.off('serverDescriptionChanged', listener);
    heard();
  };
  client.on('serverDescriptionChanged', listener);
});

export function mongoContract(name: string, start: MongodStarting): void {
  const open: Array<{ close(): Promise<void> }> = [];

  afterEach(async () => {
    for (const client of open.splice(0)) await client.close();
  });

  const clientOf = (mongod: MongodUnderContract): ReplicaSetClient => {
    const client = mongod.client();
    open.push(client);
    return client;
  };

  const admin = (client: ReplicaSetClient) => client.db('admin');

  describe(`${name} as Koala makes it a replica set`, () => {
    it('says, started for a set not made yet, that it is a member with no set name and not the writable primary', async () => {
      const client = clientOf(await start({ replSet: 'koala' }));
      const hello = await admin(client).command({ hello: 1 });
      expect(hello).toMatchObject({ isreplicaset: true, isWritablePrimary: false });
      expect(hello.setName).toBeUndefined();
    });

    it('names on its command line the set it was started for and its port, which make the set\'s config', async () => {
      const mongod = await start({ replSet: 'koala' });
      expect(replicaSetConfig(await admin(clientOf(mongod)).command({ getCmdLineOpts: 1 }))).toEqual({ _id: 'koala', members: [{ _id: 0, host: `127.0.0.1:${mongod.port}` }] });
    });

    it('is heard becoming the primary once made the set, and then says it is the set\'s writable primary', async () => {
      const mongod = await start({ replSet: 'koala' });
      const client = clientOf(mongod);
      const primary = heardBecoming(client, 'RSPrimary');
      const config = replicaSetConfig(await admin(client).command({ getCmdLineOpts: 1 }));
      expect(await admin(client).command({ replSetInitiate: config })).toMatchObject({ ok: 1 });
      await primary;
      expect(await admin(client).command({ hello: 1 })).toMatchObject({ setName: 'koala', isWritablePrimary: true });
    });

    it('refuses to be made the set a second time, from another client, as already initialized', async () => {
      const mongod = await start({ replSet: 'koala' });
      const client = clientOf(mongod);
      const config = replicaSetConfig(await admin(client).command({ getCmdLineOpts: 1 }));
      await admin(client).command({ replSetInitiate: config });
      const again = await refusal(admin(clientOf(mongod)).command({ replSetInitiate: config }));
      expect(again).toBeInstanceOf(MongoServerError);
      expect(again).toMatchObject({ code: 23, codeName: 'AlreadyInitialized' });
    });

    it('says, started on its own, that it is no member of a set, names none on its command line, and refuses to be made one', async () => {
      const mongod = await start({});
      const client = clientOf(mongod);
      const hello = await admin(client).command({ hello: 1 });
      expect(hello).toMatchObject({ isWritablePrimary: true });
      expect([hello.setName, hello.isreplicaset]).toEqual([undefined, undefined]);
      const commandLine = await admin(client).command({ getCmdLineOpts: 1 });
      expect(() => replicaSetConfig(commandLine)).toThrow(REPLICA_SET_NEEDED);
      const refused = await refusal(admin(client).command({ replSetInitiate: { _id: 'koala', members: [{ _id: 0, host: `127.0.0.1:${mongod.port}` }] } }));
      expect(refused).toBeInstanceOf(MongoServerError);
      expect(refused).toMatchObject({ code: 76, codeName: 'NoReplicationEnabled' });
    });
  });

  describe(`${name} as Koala wipes it`, () => {
    const listed = async (client: ReplicaSetClient): Promise<string[]> =>
      ((await admin(client).command({ listDatabases: 1, nameOnly: true })).databases as Array<{ name: string }>).map((one) => one.name);

    it('lists by name a database made on it, with its own admin and local ones, and no longer once it is dropped', async () => {
      const client = clientOf(await start({}));
      expect(await client.db('k1a-shop').command({ create: 'things' })).toMatchObject({ ok: 1 });
      expect(await listed(client)).toEqual(expect.arrayContaining(['admin', 'local', 'k1a-shop']));
      expect(await client.db('k1a-shop').command({ dropDatabase: 1 })).toMatchObject({ ok: 1 });
      expect(await listed(client)).not.toContain('k1a-shop');
      expect(await listed(client)).toEqual(expect.arrayContaining(['admin', 'local']));
    });
  });
}
