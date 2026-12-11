import { runOf, type TestRun } from '@koala/environments';
import { RUNS_CHECKOUT, runsRoot } from './own-run.js';

export const thisRun = (env: NodeJS.ProcessEnv): Promise<TestRun> => runOf(process.pid, runsRoot(env), RUNS_CHECKOUT);
