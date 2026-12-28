import { describe, expect, it } from 'vitest';
import { emptiedEachTime, freshDb } from '../platform/lib/test-database.js';
import { MongoAccountsStore } from './store.js';
import { accountsStoreContract } from './testing/store-contract.js';

const fresh = await emptiedEachTime();

accountsStoreContract(
  async () => (await fresh()).accounts,
  async (members) => {
    const db = await freshDb();
    if (members.length) await db.collection<{ _id: string }>('projectMembers').insertMany(members.map(({ id, ...rest }) => ({ _id: id, ...rest })));
    const store = new MongoAccountsStore(() => db);
    await store.ensureIndexes();
    return store;
  },
);

describe('a database whose emails were indexed before an account could have none', () => {
  it('is indexed again by several processes starting at once, so two accounts may have no email and no two the same one', async () => {
    const db = await freshDb();
    await db.collection('users').createIndex({ email: 1 }, { unique: true });
    const store = new MongoAccountsStore(() => db);
    await Promise.all([store.ensureIndexes(), new MongoAccountsStore(() => db).ensureIndexes()]);
    const account = (id: string, email: string) => ({ id, email, twoFactorEnabled: false, emailVerified: true, createdAt: '2026-10-01T00:00:00.000Z' });
    await store.saveUser(account('ann', ''));
    await store.saveUser(account('bo', ''));
    await store.saveUser(account('cy', 'cy@example.com'));
    await expect(store.saveUser(account('dee', 'cy@example.com'))).rejects.toMatchObject({ code: 11000 });
  });
});
