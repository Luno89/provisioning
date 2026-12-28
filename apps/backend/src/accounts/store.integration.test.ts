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
