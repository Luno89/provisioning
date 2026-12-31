import type { Db } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { keptInTheFake, watchedCollection } from '../platform/testing/watched-collection.js';
import { MongoAccountsStore } from './store.js';
import { accountsStoreContract } from './testing/store-contract.js';
import { MemoryAccountsStore } from './testing/memory-store.js';

describe('following the security mails put down to send, as Mongo hands them over', () => {
  it('says so once for each new mail, and asks for none that was already tried', async () => {
    await keptInTheFake('securityMails');
    const { collection, streams, opened } = watchedCollection('securityMails');
    let told = 0;
    const watching = new MongoAccountsStore(() => ({ collection: () => collection }) as unknown as Db).watchNewSecurityMails(() => { told += 1; });
    expect(opened).toEqual([{ pipeline: [{ $match: { operationType: { $in: ['insert', 'update', 'replace'] }, 'fullDocument.attempts': 0 } }], options: { fullDocument: 'required' } }]);
    streams[0]!.emit('change', { operationType: 'insert', fullDocument: { _id: 'm1', attempts: 0 } });
    streams[0]!.emit('change', { operationType: 'insert', fullDocument: { _id: 'm2', attempts: 0 } });
    expect(told).toBe(2);
    await watching.close();
    expect(streams[0]!.closed).toBe(1);
  });
});

accountsStoreContract(
  async () => new MemoryAccountsStore(),
  async (members) => new MemoryAccountsStore(new Map([['projectMembers', new Map(members.map((member) => [member.id, { ...member }]))]])),
);
