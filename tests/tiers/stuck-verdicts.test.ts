import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Failures } from '../lib/audits.js';
import { freshPlaces } from '../lib/fresh-places.js';
import type { Ended } from '../lib/stuck-watch.js';
import { recorded, withoutStoppedWorkers } from './failure-reporter.js';
import { doingOf } from './stuck-reporter.js';
import { failureOf, keepStopped } from './stuck-verdicts.js';

const aPlace = freshPlaces('stuck-verdicts-');

const stuck: Ended = { how: 'stuck', line: 'stuck: a.test.ts > hangs has run 10 s, with no earlier run to judge it by, and showed no sign of work for the last 10 s: its 1 process used 0 ms of processor time, wrote nothing, and none started or ended', evidence: ['  41 asleep (S), 80 ms of processor time so far: node worker'] };
const limited: Ended = { how: 'limit', line: 'a.test.ts > burns: stopped at 30 s, the limit KOALA_TEST_HANG_LIMIT sets; it was still working', evidence: [] };

describe('a run that was stopped, as its failure is recorded', () => {
  it('is marked stuck when it was called stuck, with why and the processes it had, apart from a failed assertion', () => {
    expect(failureOf(stuck, '2026-12-28T00:00:00Z')).toEqual({ at: '2026-12-28T00:00:00Z', why: `${stuck.line}\nits processes when it was stopped:\n  41 asleep (S), 80 ms of processor time so far: node worker`, stuck: true });
  });

  it('is not marked stuck when it was stopped at a limit the person set', () => {
    expect(failureOf(limited, '2026-12-28T00:00:00Z')).toEqual({ at: '2026-12-28T00:00:00Z', why: `${limited.line}\nit had no process left to read when it was stopped` });
  });

  it('is kept against the test file among the run\'s failures', () => {
    expect(recorded({ 'b.test.ts': [{ at: 'earlier' }] }, 'now', [], [], [{ name: 'a.test.ts', ended: stuck, worker: true }])).toEqual({ 'b.test.ts': [{ at: 'earlier' }], 'a.test.ts': [failureOf(stuck, 'now')] });
  });

  it('is written at once to the files a gate and a gather read, for what stops the whole process with it', () => {
    const place = aPlace();
    const env = { KOALA_GATE_FAILURES: join(place, 'failures.json'), KOALA_FAILED_NAMES: join(place, 'names.txt') };
    keepStopped(env, 'setup: apps/backend container', stuck);
    keepStopped(env, 'setup: apps/backend container', limited);
    const kept = JSON.parse(readFileSync(env.KOALA_GATE_FAILURES, 'utf8')) as Failures;
    expect(kept['setup: apps/backend container']?.map((failure) => failure.stuck)).toEqual([true, undefined]);
    expect(readFileSync(env.KOALA_FAILED_NAMES, 'utf8')).toBe(`${failureOf(stuck, '').why}\n${failureOf(limited, '').why}\n`);
  });
});

describe('the error vitest raises when a worker it started is gone', () => {
  const gone = { message: '[vitest-pool]: Worker forks emitted error.' };
  const other = { message: 'System limit for number of file watchers reached' };

  it('is left out once for each worker stopped as stuck, since that failure is already recorded as stuck', () => {
    expect(withoutStoppedWorkers([gone, other, gone], 1)).toEqual([other, gone]);
    expect(withoutStoppedWorkers([gone, gone], 2)).toEqual([]);
  });

  it('is kept when no worker was stopped, so a worker that died on its own is still a failure', () => {
    expect(withoutStoppedWorkers([gone, other], 0)).toEqual([gone, other]);
  });
});

describe('what a test file is doing, read from what its own process last wrote', () => {
  const tests = [{ doing: 'a suite › inner › adds', name: 'a suite > inner > adds' }];

  it('is its loading until its process has said anything else', () => {
    expect(doingOf('a.test.ts', tests, undefined, false)).toEqual({ key: 'loading', what: 'a.test.ts, while it loads' });
    expect(doingOf('a.test.ts', tests, { pid: 4, doing: 'loading', since: 1 }, true)).toEqual({ key: 'loading', what: 'a.test.ts, while it loads' });
  });

  it('is its shared setup before its first test, judged by that setup\'s own record', () => {
    expect(doingOf('a.test.ts', tests, { pid: 4, doing: 'beforeAll', since: 2 }, true)).toEqual({ key: 'beforeAll 2', what: 'a.test.ts > beforeAll', record: { kind: 'hook', name: 'a.test.ts > beforeAll' } });
  });

  it('is the test it is in, judged by that test\'s own record, and a new thing each time the test starts', () => {
    expect(doingOf('a.test.ts', tests, { pid: 4, doing: 'a suite › inner › adds', since: 3 }, true)).toEqual({ key: 'a suite › inner › adds 3', what: 'a.test.ts > a suite > inner > adds', record: { kind: 'test', name: 'a.test.ts > a suite > inner > adds' } });
    expect(doingOf('a.test.ts', tests, { pid: 4, doing: 'a suite › inner › adds', since: 9 }, true).key).toBe('a suite › inner › adds 9');
  });

  it('is what its process said between and after its tests, with no record to judge it by', () => {
    expect(doingOf('a.test.ts', tests, { pid: 4, doing: 'a suite › afterAll', since: 5 }, true)).toEqual({ key: 'a suite › afterAll 5', what: 'a.test.ts, in a suite › afterAll' });
    expect(doingOf('a.test.ts', tests, { pid: 4, doing: 'between tests', since: 6 }, true)).toEqual({ key: 'between tests 6', what: 'a.test.ts, between tests' });
  });

  it('is what follows its last test once its process has said it is done', () => {
    expect(doingOf('a.test.ts', tests, undefined, true)).toEqual({ key: 'done', what: 'a.test.ts, after its last test' });
  });
});
