import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { freshPlaces } from '../lib/fresh-places.js';
import { failuresIn, vitestIn } from './inner-run.js';

const FIXTURE = join(import.meta.dirname, 'fixture-fail');
const UNHANDLED = join(import.meta.dirname, 'fixture-unhandled');
const SETUP_FAILS = join(import.meta.dirname, 'fixture-setup-fails');
const aPlace = freshPlaces('failure-reporter-');

describe('the failures a tier records', () => {
  it('name every failing file and test with its error and where it was thrown, to the file a gather asks for', async () => {
    const file = join(aPlace(), 'failed-names.txt');
    const ran = await vitestIn(FIXTURE, { KOALA_FAILED_NAMES: file });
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
    const ran = await vitestIn(UNHANDLED, { KOALA_FAILED_NAMES: names, KOALA_GATE_FAILURES: failuresFile });
    expect(ran.code).toBe(1);
    const why = [
      'an error no test handled, from tests/tiers/fixture-unhandled/passes.leaks.ts: System limit for number of file watchers reached',
      '    at tests/tiers/fixture-unhandled/passes.leaks.ts:5:25',
      '    5| void Promise.reject(new Error(\'System limit for number of file watchers reached\'));',
    ].join('\n');
    expect(readFileSync(names, 'utf8')).toBe(`${why}\n`);
    const failures = failuresIn(failuresFile);
    expect(failures['tests/tiers/fixture-unhandled/passes.leaks.ts']?.[0]?.why).toBe(why);
  });

  it('keep, for each file that failed, when and what each of its failing tests failed on', async () => {
    const file = join(aPlace(), 'failures.json');
    const ran = await vitestIn(FIXTURE, { KOALA_GATE_FAILURES: file });
    expect(ran.code).toBe(1);
    const failures = failuresIn(file);
    expect(Object.keys(failures)).toEqual(['tests/tiers/fixture-fail/two.fails.ts']);
    const [failure] = failures['tests/tiers/fixture-fail/two.fails.ts'] ?? [];
    expect(Date.parse(failure?.at ?? '')).not.toBeNaN();
    expect(failure?.why).toBe('a run that fails > fails on what it expected: expected 2 to be 3 // Object.is equality\n    at tests/tiers/fixture-fail/two.fails.ts:5:15\n    5| expect(2).toBe(3);');
  });

  it('keep what the layer\'s setup failed on against the setup, once a run, and against a file only what its own code failed on', async () => {
    const file = join(aPlace(), 'failures.json');
    const ran = await vitestIn(SETUP_FAILS, { KOALA_GATE_FAILURES: file });
    expect(ran.code, `${ran.stdout}${ran.stderr}`).toBe(1);
    const failures = failuresIn(file);
    expect(Object.keys(failures).sort()).toEqual(['setup: tests/tiers/fixture-setup-fails component', 'tests/tiers/fixture-setup-fails/also-own.runs.ts']);
    expect(failures['tests/tiers/fixture-setup-fails/also-own.runs.ts']?.map(({ why }) => why)).toEqual(['a file that fails on its own > fails on what it expected: expected 2 to be 3 // Object.is equality\n    at tests/tiers/fixture-setup-fails/also-own.runs.ts:5:15\n    5| expect(2).toBe(3);']);
    const setup = failures['setup: tests/tiers/fixture-setup-fails component'] ?? [];
    expect(setup).toHaveLength(1);
    expect(setup[0]?.why).toContain('an error no test handled, from tests/tiers/fixture-setup-fails/stray.runs.ts: the layer\'s Temporal ended');
    for (const name of ['only-setup', 'also-own', 'graph']) expect(setup[0]?.why).toContain(`tests/tiers/fixture-setup-fails/${name}.runs.ts: wiping the layer's Mongo failed`);
    expect(setup[0]?.why).toContain('tests/tiers/fixture-setup-fails/graph.runs.ts > a file the layer set up without what it reads > reads what the layer never built: the repository\'s trace graph was not built for this run');
  });
});
