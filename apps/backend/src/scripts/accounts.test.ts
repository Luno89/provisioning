import { describe, expect, it } from 'vitest';
import type { DatabaseSettings } from '../platform/index.js';
import { testKeyEnv } from '../platform/testing/keys.js';
import { memoryDatabase } from '../platform/testing/memory-database.js';
import { runAccounts } from './accounts.js';

const ROOTS_SETTINGS = { ...testKeyEnv('accounts-command'), MONGO_URI: 'mongodb://root-mongo:27017/koala' };

async function rootsDatabase(init: () => Promise<void> = async () => undefined) {
  const db = memoryDatabase();
  await db.accounts.saveUser({ id: 'ann', email: 'ann@example.com', twoFactorEnabled: false, emailVerified: true, createdAt: 't', signInLinks: [{ issuer: 'https://accounts.google.com', subject: '1' }] });
  const opened: DatabaseSettings[] = [];
  const said: string[] = [];
  let closed = 0;
  const run = (args: string[], env: Record<string, string> = ROOTS_SETTINGS) => runAccounts(env, args, (line) => said.push(line), (settings) => { opened.push(settings); return { ...db, init, close: async () => { closed += 1; } }; });
  return { db, opened, said, run, closed: () => closed };
}

describe('the operator\'s accounts command, as it is run on root\'s computer', () => {
  it('readies an account for another provider sign-in in the database root\'s settings name, and says what happens next', async () => {
    const { db, opened, said, run, closed } = await rootsDatabase();
    expect(await run(['prepare-provider-link', 'ann', ' New@Example.com '])).toEqual({ code: 0 });
    const readied = await db.accounts.getUserById('ann');
    expect(readied).toMatchObject({ email: 'new@example.com', emailVerified: true });
    expect(readied?.signInLinks).toBeUndefined();
    expect(said).toEqual(['ann is now new@example.com, confirmed, with no provider linked: the next Google, GitHub or OpenID sign-in that says new@example.com is verified joins it. Root emails the person what changed.']);
    expect(opened.map((settings) => settings.mongo.uri)).toEqual([ROOTS_SETTINGS.MONGO_URI]);
    expect(closed()).toBe(1);
  });

  it('says how it is used, and opens no database, when it is not asked for something it does', async () => {
    const { opened, said, run } = await rootsDatabase();
    for (const args of [[], ['list'], ['prepare-provider-link', 'ann'], ['prepare-provider-link', 'ann', 'a@example.com', 'more']]) expect(await run(args)).toEqual({ code: 2, why: 'usage: npm run accounts -w apps/backend -- prepare-provider-link <user-id> <email>' });
    expect([opened, said]).toEqual([[], []]);
  });

  it('ends as failed, saying why, for an account that is not there and a database that does not answer', async () => {
    const { run, said, closed } = await rootsDatabase();
    expect(await run(['prepare-provider-link', 'bo', 'bo@example.com'])).toEqual({ code: 1, why: 'there is no account bo in this database' });
    expect(await run(['prepare-provider-link', 'ann', 'a@example.com'], {})).toEqual({ code: 1, why: expect.stringContaining('MONGO_URI') as unknown });
    const down = await rootsDatabase(async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:27017'); });
    expect(await down.run(['prepare-provider-link', 'ann', 'a@example.com'])).toEqual({ code: 1, why: 'connect ECONNREFUSED 127.0.0.1:27017' });
    expect([said, closed(), down.closed()]).toEqual([[], 1, 1]);
  });
});
