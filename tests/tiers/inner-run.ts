import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { SHARED_VARIABLE } from '@koala/engine-core/testing/shared';
import type { Failures } from '../lib/audits.js';
import { CHANGED_FILES, FAILED_FIRST, SAID_AT_ONCE, STOP_AT_FIRST } from '../lib/at-once.js';
import { PASSED_OFF, PASSED_ON } from '../lib/passed-on.js';
import { here } from '../lib/processes.js';
import { GATE_BRANCH } from './stuck-verdicts.js';
import { RUN_PARENT_VARIABLE, RUN_VARIABLE, WORLD_VARIABLE } from '@koala/environments';
import { GROUP, RUN_PID } from '../lib/test-runs.js';
import { LAYER_LIMIT_ASKED, SETUP_LIMIT_ASKED, SWEEP_LIMIT_ASKED, TEST_LIMIT_ASKED } from '../lib/timings.js';
import { RECORD_VARIABLE } from './own-dependencies.js';
import { TIMED_LOCK_HELD, TIMED_LOCKS } from './timed-lock.js';
import { COLLECTION, COLLECTION_OFF, RUN_TAG } from '../coupling/staged.js';

export const OUTER_RUN_VARIABLES: readonly string[] = [
  COLLECTION,
  RUN_TAG,
  'COUPLING_LIVE_DIR',
  'COUPLING_CHART_TRACE',
  'COUPLING_SHELL_TRACE',
  'COUPLING_SHELL_PRELUDE',
  'COUPLING_SHELL_UNITS',
  'NODE_V8_COVERAGE',
  'KOALA_FAILED_NAMES',
  'KOALA_GATE_FAILURES',
  'KOALA_GATE_TIMINGS',
  'KOALA_GATE_COMMIT',
  'KOALA_SETUPS',
  'KOALA_EVIDENCE_DIR',
  'KOALA_TEST_RUNS',
  RUN_PID,
  GROUP,
  RUN_VARIABLE,
  RUN_PARENT_VARIABLE,
  WORLD_VARIABLE,
  RECORD_VARIABLE,
  SHARED_VARIABLE,
  TIMED_LOCK_HELD,
  TIMED_LOCKS,
  TEST_LIMIT_ASKED,
  SETUP_LIMIT_ASKED,
  SWEEP_LIMIT_ASKED,
  LAYER_LIMIT_ASKED,
  GATE_BRANCH,
  SAID_AT_ONCE,
  STOP_AT_FIRST,
  FAILED_FIRST,
];

export type InnerEnv = Record<string, string | undefined>;

export const innerRunEnv = (mode: InnerEnv = {}): InnerEnv => ({
  ...Object.fromEntries(OUTER_RUN_VARIABLES.map((name) => [name, undefined])),
  [COLLECTION]: COLLECTION_OFF,
  [PASSED_ON]: PASSED_OFF,
  [CHANGED_FILES]: '',
  ...mode,
});

const VITEST = join(resolve(import.meta.dirname, '..', '..'), 'node_modules', '.bin', 'vitest');

export const vitestIn = (fixture: string, mode: InnerEnv, args: readonly string[] = ['run']): ReturnType<typeof here.run> =>
  here.run({ command: VITEST, args: [...args], cwd: fixture, env: innerRunEnv(mode) });

export const failuresIn = (file: string): Failures => JSON.parse(readFileSync(file, 'utf8')) as Failures;

export async function recordedRun(fixture: string, mode: InnerEnv, args?: readonly string[]): Promise<{ said: string; code: Awaited<ReturnType<typeof vitestIn>>['code']; failures: Failures }> {
  const folder = mkdtempSync(join(tmpdir(), 'recorded-run-'));
  try {
    const file = join(folder, 'failures.json');
    const run = await vitestIn(fixture, { ...mode, KOALA_GATE_FAILURES: file }, args);
    return { said: `${run.stdout}${run.stderr}`, code: run.code, failures: failuresIn(file) };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
