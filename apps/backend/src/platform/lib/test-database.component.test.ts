import { describe, expect, inject, it } from 'vitest';
import { runStamp } from '@koala/provision/testing';
import { mongoTarget } from './mongo-target.js';
import { freshDb, testDatabaseAt, testDatabaseStamp } from './test-database.js';

describe('the databases a test file makes in its layer\'s Mongo', () => {
  it('are named by the run\'s stamp and the file, so the file\'s wipe takes them all and another file\'s none', async () => {
    const stamp = testDatabaseStamp();
    expect(stamp.startsWith(`${runStamp(process.env)}_`)).toBe(true);
    expect(inject('runStamp')).toBe(runStamp(process.env));
    expect(mongoTarget({ MONGO_URI: process.env.MONGO_URI ?? '' }).dbName).toBe(stamp);
    const { dbName } = await testDatabaseAt();
    const fresh = await freshDb();
    expect([dbName, fresh.databaseName]).toEqual([expect.stringMatching(new RegExp(`^${stamp}_\\d{4}$`)), expect.stringMatching(new RegExp(`^${stamp}_\\d{4}$`))]);
    expect(new Set([dbName, fresh.databaseName]).size).toBe(2);
  });
});
