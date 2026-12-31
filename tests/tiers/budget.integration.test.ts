import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { tierEnv } from '../coupling/staged.js';
import { clockFrom } from '../lib/clock-from.js';
import { freshPlaces } from '../lib/fresh-places.js';
import { here } from '../lib/processes.js';
import type { Failures } from '../lib/audits.js';
import { liveRuns } from '../lib/test-runs.js';
import { LAYER_LIMIT_ASKED, SETUP_LIMIT_ASKED } from '../lib/timings.js';
import { innerRunEnv } from './inner-run.js';
import { runLayerProcess } from './layer-process.js';
import { layerRunArgs } from './layers.js';
import { thisRun } from './run-stamp.js';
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

const layer = (root: string, budget: number, { env = quietly(), said = () => undefined, limit }: { env?: Record<string, string | undefined>; said?: (chunk: string) => void; limit?: number } = {}) => {
  const started = join(aPlace(), 'started');
  writeFileSync(started, '');
  const ran = here.run({ command: TSX, args: [join(import.meta.dirname, 'run-layer.ts'), 'unit', '--root', join(LAYER_RUN, root), '--budget', String(budget)], cwd: CHECKOUT, env: { ...env, FIXTURE_STARTED_IN: started, ...(limit === undefined ? {} : { [LAYER_LIMIT_ASKED]: String(limit) }) } }, { stdout: said, stderr: said });
  return { ran, started: () => readFileSync(started, 'utf8').split('\n').filter(Boolean).map(Number) };
};

interface Underway { started: () => number[]; runs: string }

const stoppedOnce = async (root: string, seconds: number, underway: (now: Underway) => boolean) => {
  const place = aPlace();
  const runs = join(place, 'runs');
  const startedIn = join(place, 'started');
  writeFileSync(startedIn, '');
  const started = (): number[] => readFileSync(startedIn, 'utf8').split('\n').filter(Boolean).map(Number);
  const parent = { ...(await thisRun(process.env)), root: join(place, 'koala-tests') };
  const env = tierEnv({ ...process.env, ...innerRunEnv({ KOALA_TEST_RUNS: runs, CI: '1', FORCE_COLOR: '0', TMPDIR: place, FIXTURE_STARTED_IN: startedIn }) });
  const ended = await runLayerProcess({
    layer: 'unit', workspace: 'ws/one', command: VITEST, args: layerRunArgs('unit'), cwd: join(LAYER_RUN, root, 'ws', 'one'), env, stdio: 'ignore', parent, leftovers: { containers: false, disk: join(place, 'disk') },
    limit: { seconds, setBy: 'the test' }, limitClock: clockFrom(() => underway({ started, runs }), seconds * 1000),
  });
  return { ended, started };
};

const REPORTED ='over budget (reported until a baseline)';

describe('a test that never ends and does nothing', () => {
  it('is called stuck once it has sat flat for the least a unit test must, saying what was read flat, and is recorded as stuck and not as a failed assertion', async () => {
    const place = aPlace();
    const failures = join(place, 'failures.json');
    const names = join(place, 'failed-names.txt');
    const ran = await fixture('hangs.unit.fixture.ts', { KOALA_GATE_FAILURES: failures, KOALA_FAILED_NAMES: names });
    expect(ran.code).toBe(1);
    const said = ran.stdout + ran.stderr;
    expect(said).toMatch(/stuck: tests\/tiers\/fixture-budget\/hangs\.unit\.fixture\.ts > a test that never ends > waits for something that never comes has run \d+ s, with no earlier run to judge it by, and showed no sign of work for the last \d+ s: its 1 process used \d+ ms of processor time, wrote nothing, and none started or ended\nits processes when it was stopped:\n +\d+ asleep \(S\), /);
    expect(said).not.toContain('Test timed out');
    const kept = JSON.parse(readFileSync(failures, 'utf8')) as Failures;
    expect(Object.keys(kept).sort()).toEqual(['hangs', 'hook-hangs', 'suite-hook-hangs'].map((name) => `tests/tiers/fixture-budget/${name}.unit.fixture.ts`));
    expect(Object.values(kept).flat().map((failure) => [failure.stuck, failure.why?.slice(0, 7)])).toEqual([[true, 'stuck: '], [true, 'stuck: '], [true, 'stuck: ']]);
    expect(readFileSync(names, 'utf8')).toContain('stuck: tests/tiers/fixture-budget/hangs.unit.fixture.ts > a test that never ends > waits for something that never comes has run ');
    expect(readFileSync(names, 'utf8')).not.toContain('vitest-pool');
  });

  it('is called stuck in a hook that never ends, naming the file and the hook', async () => {
    const ran = await fixture('hook-hangs.unit.fixture.ts');
    expect(ran.code).toBe(1);
    expect(ran.stdout + ran.stderr).toContain('stuck: tests/tiers/fixture-budget/hook-hangs.unit.fixture.ts > beforeAll has run ');
  });

  it('names the file and its shared setup when it is a suite\'s hook that never ended', async () => {
    const ran = await fixture('suite-hook-hangs.unit.fixture.ts');
    expect(ran.code).toBe(1);
    expect(ran.stdout + ran.stderr).toContain('stuck: tests/tiers/fixture-budget/suite-hook-hangs.unit.fixture.ts > beforeAll has run ');
  });
});

describe('a test that works far past what its record says is usual', () => {
  it('is never stopped, passes, and is reported once as its allowance doubles', async () => {
    const record = join(aPlace(), 'timings.jsonl');
    const name = 'tests/tiers/fixture-budget/works-long.unit.fixture.ts > a test that works far past its record > burns the processor for longer than a flat test would be left';
    writeFileSync(record, ['c1', 'c2', 'c3', 'c4', 'c5'].map((commit) => `${JSON.stringify({ at: '2026-12-28T00:00:00Z', commit, kind: 'test', name, seconds: 0.05 })}\n`).join(''));
    const ran = await fixture('works-long.unit.fixture.ts', { KOALA_GATE_TIMINGS: record });
    const said = ran.stdout + ran.stderr;
    expect(ran.code, said).toBe(0);
    expect(said).toMatch(new RegExp(`${name.replace(/[.]/g, '\\.')}: \\d+ s so far, usually 50 ms over its last 5 runs; it is still working \\([\\d.]+ s of processor time, 1 process\\), so its allowance doubles to 20 s`));
    expect(said).not.toContain('stuck: ');
    expect(readFileSync(record, 'utf8').split('\n').filter(Boolean)).toHaveLength(5);
  });
});

describe('a layer\'s global setup that never ends', () => {
  it('is stopped at the limit the person set, naming the layer, the setup step it was in and what keeps it running', async () => {
    const ran = await here.run({ command: VITEST, args: ['run', '--project', 'unit'], cwd: SETUP_HANGS, env: { ...quietly(), [SETUP_LIMIT_ASKED]: '2' } });
    expect(ran.code).toBe(1);
    expect(ran.stdout + ran.stderr).toMatch(/the unit layer's global setup, in its step a setup that never ends › waiting for something that never comes: stopped at 2(\.\d)? s, the limit KOALA_SETUP_HANG_LIMIT sets; /);
    expect(ran.stdout + ran.stderr).toMatch(/what keeps process \d+ running: .*TCPServerWrap/);
  });
});

describe('a layer\'s global setup whose teardown never ends', () => {
  it('is stopped at the limit the person set, naming the layer and the setup whose teardown it was in', async () => {
    const ran = await here.run({ command: VITEST, args: ['run', '--project', 'unit'], cwd: TEARDOWN_HANGS, env: { ...quietly(), [SETUP_LIMIT_ASKED]: '2' } });
    expect(ran.code).toBe(1);
    expect(ran.stdout + ran.stderr).toMatch(/the unit layer's global setup teardown, in its step a setup whose teardown never ends: stopped at 2(\.\d)? s, the limit KOALA_SETUP_HANG_LIMIT sets; /);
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

  it('keeps how long its file\'s shared setup took in a gate\'s record, under the name a later run is judged by', async () => {
    const record = join(aPlace(), 'timings.jsonl');
    const ran = await fixture('slow-setup.unit.fixture.ts', { KOALA_GATE_TIMINGS: record, KOALA_GATE_COMMIT: 'c1' });
    expect(ran.code, ran.stdout + ran.stderr).toBe(0);
    const kept = readFileSync(record, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as { kind: string; name: string; seconds: number });
    const setup = kept.find((one) => one.kind === 'hook');
    expect(setup?.name).toBe('tests/tiers/fixture-budget/slow-setup.unit.fixture.ts > beforeAll');
    expect(setup?.seconds).toBeGreaterThanOrEqual(1);
  });
});

describe('a layer that never ends', () => {
  it('is stopped at the limit the person set while its setup never ends, saying no file had started, and fails the command', async () => {
    const { ran, started } = layer('setup-hangs', 3, { limit: 6 });
    const ended = await ran;
    expect(ended.code).toBe(1);
    expect(ended.stdout + ended.stderr).toMatch(/the unit layer of ws\/one: stopped at 6(\.\d)? s, the limit KOALA_LAYER_HANG_LIMIT sets; [^\n]*, before any of its files had started\nits processes when it was stopped:\n/);
    expect(started().filter(alive)).toEqual([]);
  });

  it('leaves nothing of the run behind when it is stopped once its setup has started a program, saying no file had started', async () => {
    const { ended, started } = await stoppedOnce('setup-hangs', 0.05, ({ started }) => started().length > 0);
    expect(ended).toEqual({ stopped: expect.stringMatching(/^the unit layer of ws\/one: stopped at 50 ms, the limit the test sets; [^\n]*, before any of its files had started\nits processes when it was stopped:\n/) as string });
    expect(started()).toHaveLength(2);
    expect(started().filter(alive)).toEqual([]);
  });

  it('is stopped only at the limit the person set while its tests keep running, each within its own budget, naming the file still running', async () => {
    const { ended, started } = await stoppedOnce('tests-run-long', 2, ({ runs }) => liveRuns(runs).some((run) => Object.values(run.files).some((file) => file.doing.includes('takes most of a second'))));
    expect(ended).toEqual({ stopped: expect.stringMatching(/^the unit layer of ws\/one: stopped at 2 s, the limit the test sets; it was still working, while running:\n {2}tests\/tiers\/fixture-layer-run\/tests-run-long\/ws\/one\/each-within-its-budget\.fixture\.ts: tests each within their own budget › takes most of a second, number \d+/) as string });
    expect(started()).toHaveLength(1);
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
      const { ran, started } = layer('setup-hangs', 3, { env, limit: 6, said: (chunk) => { said += chunk; if (said.includes('waiting for the timed-run lock')) heard(); } });
      void ran.then((ended) => { said += `\nended ${ended.code}`; heard(); });
      await waiting;
      expect(said).toContain('waiting for the timed-run lock, held by pid ');
      expect(said).toContain(' running another layer in /a/worktree since ');
      expect(said).not.toContain('ended');
      expect(started()).toEqual([]);
      holder.end();
      const result = await ran;
      expect(result.code).toBe(1);
      expect(result.stdout + result.stderr).toMatch(/the unit layer of ws\/one: stopped at 6(\.\d)? s, the limit KOALA_LAYER_HANG_LIMIT sets; [^\n]*, before any of its files had started/);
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
  it('passes, with no limit of its own to stop it, and is reported with its time and budget', async () => {
    const { ran } = layer('passes-over-budget', 6);
    const ended = await ran;
    expect(ended.code, ended.stdout + ended.stderr).toBe(0);
    expect(ended.stdout).toMatch(new RegExp(`the unit layer took \\d+ s, past its 6 s budget, ${REPORTED.replace(/[()]/g, '\\$&')}`));
  });
});
