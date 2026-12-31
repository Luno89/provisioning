import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { freshPlaces } from './fresh-places.js';
import { dropWaiting, keepWaiting, memoryWaits, waitingAmong, whileWaiting, workerOf } from './test-runs.js';

const aPlace = freshPlaces('waiting-');

describe('what a run says it is waiting to be let in by', () => {
  it('is read for any process of a tree, and for no other', () => {
    const runs = aPlace();
    keepWaiting(runs, 41, 'the timed-run lock');
    expect(waitingAmong(runs, [7, 41])).toBe('the timed-run lock');
    expect(waitingAmong(runs, [7, 42])).toBeUndefined();
    dropWaiting(runs, 41);
    expect(waitingAmong(runs, [7, 41])).toBeUndefined();
  });

  it('is nothing where no run has kept anything yet', () => {
    expect(waitingAmong(join(aPlace(), 'not-made'), [1])).toBeUndefined();
  });

  it('is said for as long as the wait lasts and no longer, whether the wait ends well or not', async () => {
    const runs = aPlace();
    let during: string | undefined;
    await expect(whileWaiting('memory', async () => { during = waitingAmong(runs, [9]); return 'let in'; }, runs, 9)).resolves.toBe('let in');
    expect(during).toBe('memory');
    expect(waitingAmong(runs, [9])).toBeUndefined();
    await expect(whileWaiting('memory', () => Promise.reject(new Error('refused')), runs, 9)).rejects.toThrow('refused');
    expect(waitingAmong(runs, [9])).toBeUndefined();
  });

  it('says how much memory each waits for, and nothing of one that waits for something else', () => {
    const runs = aPlace();
    expect(memoryWaits(join(runs, 'not-made'))).toEqual(new Map());
    keepWaiting(runs, 41, 'the timed-run lock');
    keepWaiting(runs, 42, 'memory for the VM lab', 4096);
    expect(memoryWaits(runs)).toEqual(new Map([[42, 4096]]));
    expect(waitingAmong(runs, [42])).toBe('memory for the VM lab');
    dropWaiting(runs, 42);
    expect(memoryWaits(runs)).toEqual(new Map());
  });
});

describe('the process a test file runs in', () => {
  it('is found by the file\'s path while it loads and by its id once its tests run, among the workers of its own run', () => {
    const runs = aPlace();
    mkdirSync(runs, { recursive: true });
    writeFileSync(join(runs, '100.w201-0.json'), JSON.stringify({ file: '', path: '/c/a.test.ts', doing: 'loading', since: 1 }));
    writeFileSync(join(runs, '100.w202-0.json'), JSON.stringify({ file: 'id-b', path: '/c/b.test.ts', doing: 'a test', since: 1 }));
    writeFileSync(join(runs, '999.w203-0.json'), JSON.stringify({ file: 'id-a', path: '/c/a.test.ts', doing: 'a test', since: 1 }));
    expect(workerOf(runs, 100, 'id-a', '/c/a.test.ts')).toEqual({ pid: 201, doing: 'loading', since: 1 });
    expect(workerOf(runs, 100, 'id-b', '/elsewhere/b.test.ts')).toEqual({ pid: 202, doing: 'a test', since: 1 });
    expect(workerOf(runs, 100, 'id-c', '/c/c.test.ts')).toBeUndefined();
    expect(workerOf(join(runs, 'not-made'), 100, 'id-a', '/c/a.test.ts')).toBeUndefined();
  });
});
