import type { Db } from 'mongodb';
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

const KNOWN_EMAILS_ONCE = { unique: true, partialFilterExpression: { email: { $gt: '' } } };
const account = (id: string, email: string) => ({ id, email, twoFactorEnabled: false, emailVerified: true, createdAt: '2026-10-01T00:00:00.000Z' });

async function emailRules(db: Db): Promise<Array<{ name: string; partial: boolean }>> {
  const made = await db.collection('users').indexes();
  return made
    .filter((index) => Object.keys(index.key).join() === 'email')
    .map((index) => ({ name: String(index.name), partial: index.partialFilterExpression !== undefined }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function startAsV20261218(db: Db): Promise<void> {
  await db.collection('users').createIndex({ email: 1 }, { unique: true });
  await db.collection('users').createIndex({ 'signInLinks.issuer': 1, 'signInLinks.subject': 1 });
  await db.collection('invites').createIndex({ codeHash: 1 });
  await db.collection('pendingSignUps').createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  await db.collection('passwordResets').createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  await db.collection('twoFactorCodes').createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  await db.collection('twoFactorCodes').createIndex({ ownerId: 1 });
  await db.collection('rememberedBrowsers').createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  await db.collection('rememberedBrowsers').createIndex({ ownerId: 1 });
}

async function startedTwiceAtOnce(db: Db): Promise<MongoAccountsStore> {
  const store = new MongoAccountsStore(() => db);
  await Promise.all([store.ensureIndexes(), new MongoAccountsStore(() => db).ensureIndexes()]);
  return store;
}

async function holdsThisReleasesRuleAlone(db: Db, store: MongoAccountsStore): Promise<void> {
  expect(await emailRules(db)).toEqual([{ name: 'each_known_email_once', partial: true }]);
  await store.saveUser(account('ann', ''));
  await store.saveUser(account('bo', ''));
  await store.saveUser(account('cy', 'cy@example.com'));
  await expect(store.saveUser(account('dee', 'cy@example.com'))).rejects.toMatchObject({ code: 11000 });
}

describe('what Mongo allows of two rules on the same field', () => {
  it('takes the plain rule under its default name beside the narrowed rule under a name of its own', async () => {
    const db = await freshDb();
    await db.collection('users').createIndex({ email: 1 }, { ...KNOWN_EMAILS_ONCE, name: 'narrowed' });
    await db.collection('users').createIndex({ email: 1 }, { unique: true });
    expect(await emailRules(db)).toEqual([{ name: 'email_1', partial: false }, { name: 'narrowed', partial: true }]);
  });

  it('takes the narrowed rule under a name of its own beside the plain rule under its default name', async () => {
    const db = await freshDb();
    await db.collection('users').createIndex({ email: 1 }, { unique: true });
    await db.collection('users').createIndex({ email: 1 }, { ...KNOWN_EMAILS_ONCE, name: 'narrowed' });
    expect(await emailRules(db)).toEqual([{ name: 'email_1', partial: false }, { name: 'narrowed', partial: true }]);
  });
});

describe('a database this release indexed, when root goes back to v2026.12.18 and forward again', () => {
  it('takes every index v2026.12.18 makes as it starts', async () => {
    const db = await freshDb();
    await new MongoAccountsStore(() => db).ensureIndexes();
    await startAsV20261218(db);
    expect(await emailRules(db)).toEqual([{ name: 'each_known_email_once', partial: true }, { name: 'email_1', partial: false }]);
  });

  it('is left with this release\'s rule alone once it starts again, so two accounts may have no email', async () => {
    const db = await freshDb();
    const store = new MongoAccountsStore(() => db);
    await store.ensureIndexes();
    await startAsV20261218(db);
    await store.ensureIndexes();
    await holdsThisReleasesRuleAlone(db, store);
  });
});

describe('a database whose narrowed rule was made under the plain rule\'s name', () => {
  it('has it moved to its own name, by several processes starting at once', async () => {
    const db = await freshDb();
    await db.collection('users').createIndex({ email: 1 }, KNOWN_EMAILS_ONCE);
    expect(await emailRules(db)).toEqual([{ name: 'email_1', partial: true }]);
    await holdsThisReleasesRuleAlone(db, await startedTwiceAtOnce(db));
  });
});

describe('a database whose emails were indexed before an account could have none', () => {
  it('is indexed again by several processes starting at once, so two accounts may have no email and no two the same one', async () => {
    const db = await freshDb();
    await db.collection('users').createIndex({ email: 1 }, { unique: true });
    await holdsThisReleasesRuleAlone(db, await startedTwiceAtOnce(db));
  });
});
