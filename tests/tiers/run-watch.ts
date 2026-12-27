import { existsSync } from 'node:fs';
import { alive, processEnded, runFolder, runOf } from '@koala/environments';
import type { Watched } from './cluster-turn.js';
import { RUNS_CHECKOUT } from './own-run.js';
import { sweepUnderLimit } from './sweep.js';
import { holdTimedLock, timedLockFolder } from './timed-lock.js';

async function watch({ run, leftovers }: Watched): Promise<void> {
  if (await alive(run.pid, run.started)) await processEnded(run.pid, `test run ${run.pid}`);
  if (![run, { ...run, root: leftovers.disk }].some((one) => existsSync(runFolder(one)))) {
    console.log(`test run ${run.pid} removed what it made`);
    return;
  }
  await holdTimedLock({ folder: timedLockFolder(process.env), worktree: RUNS_CHECKOUT, command: `the sweep after test run ${run.pid}`, env: process.env, say: (line) => console.log(line) });
  await sweepUnderLimit(await runOf(process.pid, run.root, run.checkout), leftovers);
  console.log(`test run ${run.pid} was killed, and what it left is removed`);
}

watch(JSON.parse(process.argv[2] ?? '') as Watched).then(() => process.exit(0), (err: unknown) => {
  console.error(err);
  process.exit(1);
});
