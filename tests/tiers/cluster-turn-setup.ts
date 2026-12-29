import { setTimeout as pause } from 'node:timers/promises';
import { succeeded } from '@koala/engine-core/processes';
import { namedSetup } from '@koala/environments/testing';
import { CLUSTER_RUN_NEEDS } from '@koala/provision/testing';
import { memoryNow } from '../lib/memory.js';
import { here } from '../lib/processes.js';
import { whileWaiting } from '../lib/test-runs.js';
import { takeClusterTurn, watchCommand } from './cluster-turn.js';
import { RUNS_CHECKOUT } from './own-run.js';
import { thisRun } from './run-stamp.js';
import { MACHINE_LEFTOVERS, sweepUnderLimit } from './sweep.js';
import { holdTimedLock, timedLockFolder } from './timed-lock.js';

const TAKEN = Symbol.for('koala.clusterTurn');
const LOOK_EVERY = 1000;
const say = (line: string): void => { process.stderr.write(`${line}\n`); };

async function turnOfThisProcess(): Promise<void> {
  const run = await thisRun(process.env);
  await takeClusterTurn({
    take: () => holdTimedLock({ folder: timedLockFolder(process.env), worktree: RUNS_CHECKOUT, command: `vitest ${process.argv.slice(2).join(' ')}`, env: process.env, say }),
    memory: () => memoryNow(),
    sweep: () => sweepUnderLimit(run, MACHINE_LEFTOVERS),
    again: () => whileWaiting('memory for a run that starts clusters', () => pause(LOOK_EVERY)),
    say,
  }, Math.ceil(CLUSTER_RUN_NEEDS / 1024 ** 2));
  await succeeded(here, watchCommand(run, MACHINE_LEFTOVERS, process.env));
}

export default namedSetup('the turn of a run that starts clusters', async (): Promise<void> => {
  const holder = globalThis as unknown as Record<typeof TAKEN, Promise<void> | undefined>;
  await (holder[TAKEN] ??= turnOfThisProcess());
});
