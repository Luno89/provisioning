import { describe, expect, it } from 'vitest';
import type { DatabaseSettings } from '../platform/index.js';
import { testKeyEnv } from '../platform/testing/keys.js';
import { memoryDatabase } from '../platform/testing/memory-database.js';
import { EVERYTHING_AT_A_KOALA, koalaOf, koalaWithPeople, whatPointsAt } from '../instances/testing/koala-removal.js';
import { instancesCommand, runInstances } from './instances.js';

const ROOTS_SETTINGS = { ...testKeyEnv('instances-command'), MONGO_URI: 'mongodb://root-mongo:27017/koala' };

function rootsDatabase(init: () => Promise<void> = async () => undefined) {
  const db = memoryDatabase();
  const opened: DatabaseSettings[] = [];
  let closed = 0;
  return { db, opened, closed: () => closed, open: (settings: DatabaseSettings) => { opened.push(settings); return { ...db, init, close: async () => { closed += 1; } }; } };
}

describe('the operator\'s instances command, as it is run on root\'s computer', () => {
  it('works on the database root\'s settings name, says what it did, and ends with the command\'s own answer, closing the database each time', async () => {
    const { db, open, opened, closed } = rootsDatabase();
    await koalaWithPeople(db, 'owner-1');
    const said: string[] = [];
    const say = (line: string) => said.push(line);
    expect(await runInstances(ROOTS_SETTINGS, ['remove', koalaOf('owner-1')], say, open)).toEqual({ code: 0 });
    expect(await whatPointsAt(db, 'owner-1')).toEqual({});
    expect(await runInstances(ROOTS_SETTINGS, ['list'], say, open)).toEqual({ code: 0 });
    expect(await runInstances(ROOTS_SETTINGS, ['mend'], say, open)).toEqual({ code: 2 });
    expect(said.map((line) => line.split(':')[0])).toEqual([`removed ${koalaOf('owner-1')}`, 'no instances registered', 'usage']);
    expect(opened.map((settings) => settings.mongo.uri)).toEqual(Array(3).fill(ROOTS_SETTINGS.MONGO_URI));
    expect(closed()).toBe(3);
  });

  it('ends as failed, saying why, when root\'s settings name no database or the database does not answer', async () => {
    const said: string[] = [];
    const say = (line: string) => said.push(line);
    expect(await runInstances({}, ['list'], say, rootsDatabase().open)).toEqual({ code: 1, why: expect.stringContaining('MONGO_URI') as unknown });

    const down = rootsDatabase(async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:27017'); });
    expect(await runInstances(ROOTS_SETTINGS, ['list'], say, down.open)).toEqual({ code: 1, why: 'connect ECONNREFUSED 127.0.0.1:27017' });
    expect(down.closed()).toBe(1);
    expect(said).toEqual([]);
  });
});

describe('the operator\'s instances command', () => {
  it('removes a Koala with the same things its owner\'s removal takes with it, says so, and leaves another Koala alone', async () => {
    const db = memoryDatabase();
    await koalaWithPeople(db, 'owner-1');
    await koalaWithPeople(db, 'owner-2');
    const said: string[] = [];

    expect(await instancesCommand(db, ['remove', koalaOf('owner-1')], (line) => said.push(line))).toBe(0);
    expect(said).toHaveLength(1);
    const [removedLine, counts] = said[0]!.split(': ');
    expect(removedLine).toBe(`removed ${koalaOf('owner-1')}`);
    expect(JSON.parse(counts!)).toEqual(EVERYTHING_AT_A_KOALA);
    expect(await whatPointsAt(db, 'owner-1')).toEqual({});
    expect(await whatPointsAt(db, 'owner-2')).toEqual(EVERYTHING_AT_A_KOALA);
  });

  it('lists the Koalas root knows, and refuses what it does not know how to do', async () => {
    const db = memoryDatabase();
    await koalaWithPeople(db, 'owner-1');
    const said: string[] = [];
    expect(await instancesCommand(db, ['list'], (line) => said.push(line))).toBe(0);
    expect(said).toEqual([`${koalaOf('owner-1')}\towner-1\t`]);
    expect(await instancesCommand(db, ['remove'], (line) => said.push(line))).toBe(2);
  });
});
