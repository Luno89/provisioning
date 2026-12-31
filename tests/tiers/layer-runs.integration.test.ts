import { closeSync, existsSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DISK_TESTS, runStamp, RUN_VARIABLE, runEnv, type TestRun } from '@koala/environments';
import { gatherEnv } from '../coupling/artifacts.js';
import { clockFrom } from '../lib/clock-from.js';
import { freshPlaces } from '../lib/fresh-places.js';
import { innerRunEnv } from './inner-run.js';
import { runLayerProcess } from './layer-process.js';
import { thisRun } from './run-stamp.js';
import { here } from '../lib/processes.js';

const CHECKOUT = resolve(import.meta.dirname, '..', '..');
const VITEST = join(CHECKOUT, 'node_modules', '.bin', 'vitest');
const DIES = join(import.meta.dirname, 'fixture-layer-dies');
const DIRECT = join(import.meta.dirname, 'fixture-direct');
const aPlace = freshPlaces('layer-runs-');

interface Said { run: string; folder: string }

describe('two layers one gather starts, the first of which dies', () => {
  it('each run as a child of the gather\'s run, and what the first left is removed before the second starts, though the gather lives on', async () => {
    const place = aPlace();
    const runsIn = join(place, 'runs.jsonl');
    writeFileSync(runsIn, '');
    const gather: TestRun = { ...(await thisRun(process.env)), root: join(place, 'koala-tests') };
    const env = gatherEnv({ ...process.env, ...innerRunEnv({ KOALA_TEST_RUNS: join(place, 'status'), CI: '1', FORCE_COLOR: '0', TMPDIR: place, FIXTURE_RUNS_IN: runsIn }) }, undefined, gather);
    const layer = async (name: string, limit: number | undefined, extra: Record<string, string>) => {
      const log = join(place, `${name}.log`);
      const out = openSync(log, 'w');
      try {
        return { ended: await runLayerProcess({ layer: 'unit', workspace: 'a fixture', ...(limit === undefined ? {} : { limit: { seconds: limit, setBy: 'the test' }, limitClock: clockFrom(() => readFileSync(runsIn, 'utf8') !== '', limit * 1000) }), command: VITEST, args: ['run', '--project', 'unit'], cwd: DIES, env: { ...env, ...extra }, stdio: ['ignore', out, out], parent: gather, leftovers: { containers: false, disk: DISK_TESTS } }), said: readFileSync(log, 'utf8') };
      } finally {
        closeSync(out);
      }
    };
    const first = await layer('first', 0.05, { FIXTURE_HANGS: '1' });
    expect('stopped' in first.ended, first.said).toBe(true);
    const [dead] = readFileSync(runsIn, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Said);
    expect(existsSync(dead!.folder)).toBe(false);
    const second = await layer('second', undefined, {});
    const { said } = second;
    expect(second.ended, said).toEqual({ code: 0 });
    const [, alive] = readFileSync(runsIn, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Said);
    expect(runStamp({ [RUN_VARIABLE]: alive!.run })).not.toBe(runStamp({ [RUN_VARIABLE]: dead!.run }));
    expect(runStamp({ ...env, [RUN_VARIABLE]: dead!.run }).startsWith(runStamp(runEnv(gather)))).toBe(true);
  });
});

describe('one file a developer runs with vitest directly', () => {
  it('runs in a run of its own, made as a tier makes one, so a setup that knows its stamp when loaded passes', async () => {
    const place = aPlace();
    const ran = await here.run({ command: VITEST, args: ['run', 'stamped.component.test.mts'], cwd: DIRECT, env: innerRunEnv({ KOALA_TEST_RUNS: join(place, 'status'), CI: '1', FORCE_COLOR: '0', TMPDIR: place }) });
    expect(ran.code, ran.stdout + ran.stderr).toBe(0);
    expect(ran.stdout).toContain('1 passed');
  });
});
