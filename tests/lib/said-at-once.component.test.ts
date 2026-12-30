import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { TestModule } from 'vitest/node';
import { untilFileSays } from '@koala/environments/testing/watch-file';
import AtOnceReporter from '../tiers/at-once-reporter.js';
import { innerRunEnv } from '../tiers/inner-run.js';
import { runLayerProcess } from '../tiers/layer-process.js';
import { thisRun } from '../tiers/run-stamp.js';
import { SAID_AT_ONCE, saidBeside, sayAtOnce, saySlow, slowIn, slowUnder, STOP_AT_FIRST } from './at-once.js';
import { freshPlaces } from './fresh-places.js';
import { watchQuiet } from './quiet-watch.js';
import type { Timed, TimedKind } from './timings.js';

const aPlace = freshPlaces('said-at-once-');
const usually = (file: string, kind: TimedKind, name: string, seconds: number): void =>
  writeFileSync(file, ['c1', 'c2', 'c3', 'c4', 'c5'].map((commit) => `${JSON.stringify({ at: '2026-12-28T00:00:00.000Z', commit, kind, name, seconds } satisfies Timed)}\n`).join(''));

describe('what a run says at once, under a gate that keeps the run\'s output in a log', () => {
  it('reaches the gate\'s console as it is said, and what was said last is there once the watch has stopped', async () => {
    const place = aPlace();
    const said = join(place, 'logs', 'at-once.jsonl');
    const console_ = join(place, 'console');
    const out = openSync(console_, 'w');
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const watch = watchQuiet({ progress: true, out, said, env: { KOALA_TEST_RUNS: join(place, 'runs') } });
    try {
      expect(watch.env[SAID_AT_ONCE]).toBe(said);
      sayAtOnce({ lines: ['✗ failed just now: a.test.ts', '    run it alone: cd here'] }, watch.env);
      await untilFileSays(console_, /run it alone: cd here/, watch.ended.then(() => 'the watch ended'));
      sayAtOnce({ lines: ['said last'] }, watch.env);
    } finally {
      watch.stop();
      await watch.ended;
      closeSync(out);
      errors.mockRestore();
    }
    expect(readFileSync(console_, 'utf8')).toContain('✗ failed just now: a.test.ts\n    run it alone: cd here\nsaid last\n');
  });

  it('is said once for each step or layer, whose own file is followed, and the summary reads them all', () => {
    const place = aPlace();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      saySlow('b took long', { [SAID_AT_ONCE]: saidBeside(join(place, 'unit.log')) });
      saySlow('a took long', { [SAID_AT_ONCE]: saidBeside(join(place, 'backend.component.log')) });
    } finally {
      errors.mockRestore();
    }
    writeFileSync(join(place, 'unit.log'), 'not a line of it');
    expect(saidBeside(join(place, 'unit.log'))).not.toBe(saidBeside(join(place, 'backend.component.log')));
    expect(slowUnder(place)).toEqual(['a took long', 'b took long']);
  });
});

describe('a file or a layer that ends far past its usual time', () => {
  it('is said the moment a file ends, passed or failed, with its time and its usual time', () => {
    const place = aPlace();
    const record = join(place, 'timings.jsonl');
    usually(record, 'file', 'tests/coupling/shell-trace.integration.test.ts', 66);
    vi.stubEnv('KOALA_GATE_TIMINGS', record);
    vi.stubEnv(SAID_AT_ONCE, join(place, 'said'));
    vi.stubEnv(STOP_AT_FIRST, undefined);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const ended = (moduleId: string, seconds: number) => ({ id: moduleId, moduleId, state: () => 'passed', diagnostic: () => ({ duration: seconds * 1000 }) }) as unknown as TestModule;
    try {
      const reporter = new AtOnceReporter();
      reporter.onTestModuleEnd(ended(join(import.meta.dirname, '..', 'coupling', 'shell-trace.integration.test.ts'), 64.7 * 60));
      reporter.onTestModuleEnd(ended(join(import.meta.dirname, 'never-timed.test.ts'), 6000));
    } finally {
      errors.mockRestore();
      vi.unstubAllEnvs();
    }
    expect(slowIn(join(place, 'said'))).toEqual(['tests/coupling/shell-trace.integration.test.ts took 64.7 min, usually 66 s over its last 5 runs']);
  });

  it('is said the moment a layer\'s process ends', async () => {
    const place = aPlace();
    const record = join(place, 'timings.jsonl');
    usually(record, 'layer', 'unit a fixture', 10);
    vi.stubEnv(SAID_AT_ONCE, join(place, 'said'));
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const times = [0, 600_000];
    try {
      mkdirSync(join(place, 'disk'));
      const ended = await runLayerProcess({ layer: 'unit', workspace: 'a fixture', command: process.execPath, args: ['--version'], cwd: place, env: { ...process.env, ...innerRunEnv({ KOALA_GATE_TIMINGS: record, KOALA_TEST_RUNS: join(place, 'runs') }) }, stdio: 'ignore', parent: { ...(await thisRun(process.env)), root: join(place, 'koala-tests') }, leftovers: { containers: false, disk: join(place, 'disk') }, now: () => times.shift() ?? 600_000 });
      expect(ended).toEqual({ code: 0 });
    } finally {
      errors.mockRestore();
      vi.unstubAllEnvs();
    }
    expect(existsSync(join(place, 'said'))).toBe(true);
    expect(slowIn(join(place, 'said'))).toEqual(['the unit layer of a fixture took 10.0 min, usually 10 s over its last 5 runs']);
  });
});
