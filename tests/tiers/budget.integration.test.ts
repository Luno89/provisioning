import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { freshPlaces } from '../lib/fresh-places.js';
import { here } from '../lib/processes.js';
import { SETUP_LIMIT_ASKED } from '../lib/timings.js';
import { innerRunEnv } from './inner-run.js';
import { TIMED_LOCKS, timedLockFolder } from './timed-lock.js';

const CHECKOUT = resolve(import.meta.dirname, '..', '..');
const VITEST = join(CHECKOUT, 'node_modules', '.bin', 'vitest');
const TSX = join(CHECKOUT, 'node_modules', '.bin', 'tsx');
const BUDGET = join(import.meta.dirname, 'fixture-budget');
const LAYER_RUN = join(import.meta.dirname, 'fixture-layer-run');
const SETUP_HANGS = join(import.meta.dirname, 'fixture-setup-hangs');
const TEARDOWN_HANGS = join(import.meta.dirname, 'fixture-teardown-hangs');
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

const quietly = (): Record<string, string | undefined> => {
  const place = aPlace();
  return innerRunEnv({ KOALA_TEST_RUNS: join(place, 'runs'), CI: '1', FORCE_COLOR: '0', [TIMED_LOCKS]: join(place, 'locks') });
};

const fixture = (file: string, env: Record<string, string> = {}) => here.run({ command: VITEST, args: ['run', '--project', 'unit', file], cwd: BUDGET, env: { ...quietly(), ...env } });

const layer = (root: string, budget: number, env = quietly(), said: (chunk: string) => void = () => undefined) => {
  const started = join(aPlace(), 'started');
  writeFileSync(started, '');
  const ran = here.run({ command: TSX, args: [join(import.meta.dirname, 'run-layer.ts'), 'unit', '--root', join(LAYER_RUN, root), '--budget', String(budget)], cwd: CHECKOUT, env: { ...env, FIXTURE_STARTED_IN: started } }, { stdout: said, stderr: said });
  return { ran, started: () => readFileSync(started, 'utf8').split('\n').filter(Boolean).map(Number) };
};

const REPORTED = 'over budget (reported until a baseline)';

describe('a test that never ends', () => {
  it('is stopped at its layer\'s hang limit, naming the test, its layer and the limit', async () => {
    const ran = await fixture('hangs.unit.fixture.ts');
    expect(ran.code).toBe(1);
    expect(ran.stdout + ran.stderr).toContain('tests/tiers/fixture-budget/hangs.unit.fixture.ts > a test that never ends > waits for something that never comes: stopped at 10 s, the hang limit of a unit test');
  });

  it('is stopped in a hook that never ends, naming the file, the hook and the limit', async () => {
    const ran = await fixture('hook-hangs.unit.fixture.ts');
    expect(ran.code).toBe(1);
    expect(ran.stdout + ran.stderr).toContain('tests/tiers/fixture-budget/hook-hangs.unit.fixture.ts > beforeAll: stopped at 10 s, the hang limit of a hook of a unit test');
  });

  it('names the hook of a suite that never ended, though the suite\'s afterAll ran after it', async () => {
    const ran = await fixture('suite-hook-hangs.unit.fixture.ts');
    expect(ran.code).toBe(1);
    expect(ran.stdout + ran.stderr).toContain('tests/tiers/fixture-budget/suite-hook-hangs.unit.fixture.ts > a suite whose setup never ends > beforeAll: stopped at 10 s, the hang limit of a hook of a unit test');
  });
});

describe('a layer\'s global setup that never ends', () => {
  it('is stopped at its hang limit, naming the layer and the setup step it was in', async () => {
    const ran = await here.run({ command: VITEST, args: ['run', '--project', 'unit'], cwd: SETUP_HANGS, env: { ...quietly(), [SETUP_LIMIT_ASKED]: '2' } });
    expect(ran.code).toBe(1);
    expect(ran.stdout + ran.stderr).toContain('the unit layer\'s global setup was stopped at 2 s, its hang limit, in its step a setup that never ends › waiting for something that never comes');
  });
});

describe('a layer\'s global setup whose teardown never ends', () => {
  it('is stopped at its hang limit, naming the layer and the setup whose teardown it was in', async () => {
    const ran = await here.run({ command: VITEST, args: ['run', '--project', 'unit'], cwd: TEARDOWN_HANGS, env: { ...quietly(), [SETUP_LIMIT_ASKED]: '2' } });
    expect(ran.code).toBe(1);
    expect(ran.stdout + ran.stderr).toContain('the unit layer\'s global setup teardown was stopped at 2 s, its hang limit, in its step a setup whose teardown never ends');
  });
});

describe('a test that passes past its speed budget', () => {
  it('passes, and the run reports it with its time and its budget, never in the file of failed names', async () => {
    const names = join(aPlace(), 'failed-names.txt');
    const ran = await fixture('slow.unit.fixture.ts', { KOALA_FAILED_NAMES: names });
    expect(ran.code, ran.stdout + ran.stderr).toBe(0);
    expect(ran.stdout).toMatch(new RegExp(`tests/tiers/fixture-budget/slow\\.unit\\.fixture\\.ts > a test that passes slowly > works past its budget before it ends: 1\\.\\d s, past the 1 s budget of a unit test, over budget \\(reported until a baseline\\)`));
    expect(existsSync(names) ? readFileSync(names, 'utf8') : '').toBe('');
  });

  it('writes what ran past its budget to the file a gather asks for, one line each', async () => {
    const over = join(aPlace(), 'over-budget.txt');
    const ran = await fixture('slow.unit.fixture.ts', { KOALA_OVER_BUDGET: over });
    expect(ran.code, ran.stdout + ran.stderr).toBe(0);
    expect(readFileSync(over, 'utf8')).toMatch(/^tests\/tiers\/fixture-budget\/slow\.unit\.fixture\.ts > a test that passes slowly > works past its budget before it ends: 1\.\d s, past the 1 s budget of a unit test, over budget \(reported until a baseline\)\n$/);
  });

  it('passes when its file\'s shared setup takes past its budget, and the run reports the file with that setup\'s time', async () => {
    const ran = await fixture('slow-setup.unit.fixture.ts');
    expect(ran.code, ran.stdout + ran.stderr).toBe(0);
    expect(ran.stdout).toMatch(/tests\/tiers\/fixture-budget\/slow-setup\.unit\.fixture\.ts: its shared setup took 1\.\d s, past the 1 s budget of the setup of a unit test, over budget \(reported until a baseline\)/);
  });
});

describe('a layer that never ends', () => {
  it('is stopped at twice its budget while its setup never ends, saying no file had started, and leaves nothing of the run behind', async () => {
    const { ran, started } = layer('setup-hangs', 3);
    const ended = await ran;
    expect(ended.code).toBe(1);
    expect(ended.stdout + ended.stderr).toContain('the unit layer was stopped at 6 s, its hang limit, twice its 3 s budget, before any of its files had started');
    expect(started()).toHaveLength(2);
    expect(started().filter(alive)).toEqual([]);
  });

  it('is stopped at twice its budget while its tests run, each within its own budget, naming the file still running', async () => {
    const { ran, started } = layer('tests-run-long', 3);
    const ended = await ran;
    expect(ended.code).toBe(1);
    expect(ended.stdout + ended.stderr).toMatch(/the unit layer was stopped at 6 s, its hang limit, twice its 3 s budget, while running:\n {2}tests\/tiers\/fixture-layer-run\/tests-run-long\/ws\/one\/each-within-its-budget\.fixture\.ts: tests each within their own budget › takes most of a second, number \d+/);
    expect(started().filter(alive)).toEqual([]);
  });

  it('waits for the lock a timed run holds, naming its holder, and starts only once it is let go', async () => {
    const env = quietly();
    const holder = new PassThrough();
    let held = '';
    const holding = new Promise<void>((done) => {
      here.start({ command: TSX, args: [join(import.meta.dirname, 'fixture-lock', 'hold.ts'), timedLockFolder(env), 'another layer'], cwd: CHECKOUT, env }, { input: holder, heard: { stdout: (chunk) => { held += chunk; if (held.includes('holding as ')) done(); } } });
    });
    await holding;
    try {
      let said = '';
      let heard!: () => void;
      const waiting = new Promise<void>((done) => { heard = done; });
      const { ran, started } = layer('setup-hangs', 3, env, (chunk) => { said += chunk; if (said.includes('waiting for the timed-run lock')) heard(); });
      void ran.then((ended) => { said += `\nended ${ended.code}`; heard(); });
      await waiting;
      expect(said).toContain('waiting for the timed-run lock, held by pid ');
      expect(said).toContain(' running another layer in /a/worktree since ');
      expect(said).not.toContain('ended');
      expect(started()).toEqual([]);
      holder.end();
      const result = await ran;
      expect(result.code).toBe(1);
      expect(result.stdout + result.stderr).toContain('the unit layer was stopped at 6 s, its hang limit, twice its 3 s budget, before any of its files had started');
    } finally {
      holder.end();
    }
  });

  it('refuses a budget above the one its layer is given', async () => {
    const { ran } = layer('tests-run-long', 121);
    const ended = await ran;
    expect(ended.code).toBe(1);
    expect(ended.stdout + ended.stderr).toContain('--budget 121 is above the 120 s the unit layer may take; a budget only comes down');
  });
});

describe('a layer past its speed budget', () => {
  it('passes while under twice its budget, and is reported with its time and budget', async () => {
    const { ran } = layer('passes-over-budget', 6);
    const ended = await ran;
    expect(ended.code, ended.stdout + ended.stderr).toBe(0);
    expect(ended.stdout).toMatch(new RegExp(`the unit layer took \\d+ s, past its 6 s budget, ${REPORTED.replace(/[()]/g, '\\$&')}`));
  });
});
