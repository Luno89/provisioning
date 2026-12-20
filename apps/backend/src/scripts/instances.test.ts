import { describe, expect, it } from 'vitest';
import { memoryDatabase } from '../platform/testing/memory-database.js';
import { EVERYTHING_AT_A_KOALA, koalaOf, koalaWithPeople, whatPointsAt } from '../instances/testing/koala-removal.js';
import { instancesCommand } from './instances.js';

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
