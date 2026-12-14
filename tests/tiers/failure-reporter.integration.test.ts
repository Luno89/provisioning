import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Failures } from '../lib/audits.js';
import { freshPlaces } from '../lib/fresh-places.js';
import { here } from '../lib/processes.js';
import { innerRunEnv } from './inner-run.js';

const CHECKOUT = resolve(import.meta.dirname, '..', '..');
const FIXTURE = join(import.meta.dirname, 'fixture-fail');
const UNHANDLED = join(import.meta.dirname, 'fixture-unhandled');
const aPlace = freshPlaces('failure-reporter-');

describe('the failures a tier records', () => {
  it('name every failing file and test with its error and where it was thrown, to the file a gather asks for', async () => {
    const file = join(aPlace(), 'failed-names.txt');
    const ran = await here.run({ command: join(CHECKOUT, 'node_modules', '.bin', 'vitest'), args: ['run'], cwd: FIXTURE, env: innerRunEnv({ KOALA_FAILED_NAMES: file }) });
    expect(ran.code).toBe(1);
    expect(readFileSync(file, 'utf8')).toBe([
      'tests/tiers/fixture-fail/two.fails.ts > a run that fails > fails on what it expected: expected 2 to be 3 // Object.is equality',
      '    at tests/tiers/fixture-fail/two.fails.ts:5:15',
      '    5| expect(2).toBe(3);',
      '',
    ].join('\n'));
  });

  it('name an error no test handled, which fails the run though every test passed, with where it came from', async () => {
    const names = join(aPlace(), 'failed-names.txt');
    const failuresFile = join(aPlace(), 'failures.json');
    const ran = await here.run({ command: join(CHECKOUT, 'node_modules', '.bin', 'vitest'), args: ['run'], cwd: UNHANDLED, env: innerRunEnv({ KOALA_FAILED_NAMES: names, KOALA_GATE_FAILURES: failuresFile }) });
    expect(ran.code).toBe(1);
    const why = [
      'an error no test handled, from tests/tiers/fixture-unhandled/passes.leaks.ts: System limit for number of file watchers reached',
      '    at tests/tiers/fixture-unhandled/passes.leaks.ts:5:25',
      '    5| void Promise.reject(new Error(\'System limit for number of file watchers reached\'));',
    ].join('\n');
    expect(readFileSync(names, 'utf8')).toBe(`${why}\n`);
    const failures = JSON.parse(readFileSync(failuresFile, 'utf8')) as Failures;
    expect(failures['tests/tiers/fixture-unhandled/passes.leaks.ts']?.[0]?.why).toBe(why);
  });

  it('keep, for each file that failed, when and what each of its failing tests failed on', async () => {
    const file = join(aPlace(), 'failures.json');
    const ran = await here.run({ command: join(CHECKOUT, 'node_modules', '.bin', 'vitest'), args: ['run'], cwd: FIXTURE, env: innerRunEnv({ KOALA_GATE_FAILURES: file }) });
    expect(ran.code).toBe(1);
    const failures = JSON.parse(readFileSync(file, 'utf8')) as Failures;
    expect(Object.keys(failures)).toEqual(['tests/tiers/fixture-fail/two.fails.ts']);
    const [failure] = failures['tests/tiers/fixture-fail/two.fails.ts'] ?? [];
    expect(Date.parse(failure?.at ?? '')).not.toBeNaN();
    expect(failure?.why).toBe('a run that fails > fails on what it expected: expected 2 to be 3 // Object.is equality\n    at tests/tiers/fixture-fail/two.fails.ts:5:15\n    5| expect(2).toBe(3);');
  });
});
