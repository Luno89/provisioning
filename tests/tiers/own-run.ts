import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SHARED_VARIABLE } from '@koala/engine-core/testing/shared';
import { RUN_PARENT_VARIABLE, RUN_VARIABLE, runEnv, TESTS_FOLDER, thisProcessRun } from '@koala/environments/run';

export const RUNS_CHECKOUT = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/, '');

export const runsRoot = (env: NodeJS.ProcessEnv): string => join(env[SHARED_VARIABLE] ?? tmpdir(), TESTS_FOLDER);

export function ownRunUnlessGiven(env: NodeJS.ProcessEnv): void {
  if (env[RUN_VARIABLE]) return;
  Object.assign(env, runEnv(thisProcessRun(runsRoot(env), RUNS_CHECKOUT, env[RUN_PARENT_VARIABLE])));
}
