import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { freshPlaces } from '../lib/fresh-places.js';
import { here } from '../lib/processes.js';

const CHECKOUT = resolve(import.meta.dirname, '..', '..');
const VITEST = join(CHECKOUT, 'node_modules', '.bin', 'vitest');
const TSX = join(CHECKOUT, 'node_modules', '.bin', 'tsx');
const BUDGET = join(import.meta.dirname, 'fixture-budget');
const LAYER_RUN = join(import.meta.dirname, 'fixture-layer-run');
const aPlace = freshPlaces('budget-');

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw err;
  }
};

const quietly = (): Record<string, string> => {
  const place = aPlace();
  return { KOALA_TEST_RUNS: join(place, 'runs'), CI: '1', FORCE_COLOR: '0' };
};

const fixture = (file: string, env: Record<string, string> = {}) => here.run({ command: VITEST, args: ['run', '--project', 'unit', file], cwd: BUDGET, env: { ...quietly(), ...env } });

const underCoverage = (): Record<string, string> => ({ COUPLING_COVERAGE: join(aPlace(), 'runs') });

const layer = (root: string, budget: number) => {
  const started = join(aPlace(), 'started');
  writeFileSync(started, '');
  const ran = here.run({ command: TSX, args: [join(import.meta.dirname, 'run-layer.ts'), 'unit', '--root', join(LAYER_RUN, root), '--budget', String(budget)], cwd: CHECKOUT, env: { ...quietly(), FIXTURE_STARTED_IN: started } });
  return { ran, started: () => readFileSync(started, 'utf8').split('\n').filter(Boolean).map(Number) };
};

describe('a test past its budget', () => {
  it('is stopped at its layer\'s budget, naming the test, its layer and the budget', async () => {
    const ran = await fixture('hangs.unit.fixture.ts');
    expect(ran.code).toBe(1);
    expect(ran.stdout + ran.stderr).toContain('tests/tiers/fixture-budget/hangs.unit.fixture.ts > a test that never ends > waits for something that never comes: stopped at 1 s, the most a unit test may take');
  });

  it('is stopped in a hook that never ends, naming the file, the hook and the budget', async () => {
    const ran = await fixture('hook-hangs.unit.fixture.ts');
    expect(ran.code).toBe(1);
    expect(ran.stdout + ran.stderr).toContain('tests/tiers/fixture-budget/hook-hangs.unit.fixture.ts > beforeAll: stopped at 1 s, the most a hook of a unit test may take');
  });

  it('names the hook of a suite that never ended, though the suite\'s afterAll ran after it', async () => {
    const ran = await fixture('suite-hook-hangs.unit.fixture.ts');
    expect(ran.code).toBe(1);
    expect(ran.stdout + ran.stderr).toContain('tests/tiers/fixture-budget/suite-hook-hangs.unit.fixture.ts > a suite whose setup never ends > beforeAll: stopped at 1 s, the most a hook of a unit test may take');
  });
});

describe('a test that passes past its budget', () => {
  it('fails the run and is named, with its time and its budget, in the file a gather asks for', async () => {
    const names = join(aPlace(), 'failed-names.txt');
    const ran = await here.run({ command: VITEST, args: ['run', '--project', 'unit', 'slow.unit.fixture.ts'], cwd: BUDGET, env: { ...quietly(), KOALA_FAILED_NAMES: names } });
    expect(ran.code).toBe(1);
    expect(readFileSync(names, 'utf8')).toMatch(/^tests\/tiers\/fixture-budget\/slow\.unit\.fixture\.ts > a test that passes slowly > works past its budget before it ends: 1\.\d s, over the 1 s a unit test may take\n$/);
  });
});

describe('a unit test under the coverage gather', () => {
  it('passes past the 1 s the plain run holds it to, its time judged only there', async () => {
    const ran = await fixture('slow.unit.fixture.ts', underCoverage());
    expect(ran.stdout + ran.stderr).not.toContain('over the 1 s a unit test may take');
    expect(ran.code).toBe(0);
  });

  it('is stopped at the 10 s hang limit when it never ends, naming that limit', async () => {
    const ran = await fixture('hangs.unit.fixture.ts', underCoverage());
    expect(ran.code).toBe(1);
    expect(ran.stdout + ran.stderr).toContain('tests/tiers/fixture-budget/hangs.unit.fixture.ts > a test that never ends > waits for something that never comes: stopped at 10 s, the hang limit of a unit test under coverage, which judges no unit test\'s time');
  });
});

describe('a layer past its budget', () => {
  it('is stopped while its setup never ends, saying no file had started, and leaves nothing of the run behind', async () => {
    const { ran, started } = layer('setup-hangs', 3);
    const ended = await ran;
    expect(ended.code).toBe(1);
    expect(ended.stdout + ended.stderr).toContain('the unit layer was stopped at 3 s, the most it may take, before any of its files had started');
    expect(started()).toHaveLength(2);
    expect(started().filter(alive)).toEqual([]);
  });

  it('is stopped while its tests run, each within its own budget, naming the file still running', async () => {
    const { ran, started } = layer('tests-run-long', 3);
    const ended = await ran;
    expect(ended.code).toBe(1);
    expect(ended.stdout + ended.stderr).toMatch(/the unit layer was stopped at 3 s, the most it may take, while running:\n {2}tests\/tiers\/fixture-layer-run\/tests-run-long\/ws\/one\/each-within-its-budget\.fixture\.ts: tests each within their own budget › takes most of a second, number \d+/);
    expect(started().filter(alive)).toEqual([]);
  });

  it('refuses a budget above the one its layer is given', async () => {
    const { ran } = layer('tests-run-long', 121);
    const ended = await ran;
    expect(ended.code).toBe(1);
    expect(ended.stdout + ended.stderr).toContain('--budget 121 is above the 120 s the unit layer may take; a budget only comes down');
  });
});
