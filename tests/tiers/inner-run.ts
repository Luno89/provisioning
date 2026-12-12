import { SHARED_VARIABLE } from '@koala/engine-core/testing/shared';
import { RUN_PARENT_VARIABLE, RUN_VARIABLE, WORLD_VARIABLE } from '@koala/environments';
import { GROUP, RUN_PID } from '../lib/test-runs.js';
import { SETUP_LIMIT_ASKED } from '../lib/timings.js';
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
  SETUP_LIMIT_ASKED,
];

export type InnerEnv = Record<string, string | undefined>;

export const innerRunEnv = (mode: InnerEnv = {}): InnerEnv => ({
  ...Object.fromEntries(OUTER_RUN_VARIABLES.map((name) => [name, undefined])),
  [COLLECTION]: COLLECTION_OFF,
  ...mode,
});
