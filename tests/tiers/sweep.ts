import { DISK_TESTS, type TestRun } from '@koala/environments';
import { setupStepNow, sweepGoneRuns } from '@koala/environments/testing';
import { terminalReporter } from '@koala/provision';
import { limitAsked } from '../lib/stuck.js';
import { stuckSaid, watchStuck, withHeldOpen } from '../lib/stuck-watch.js';
import { keepTook, usualOfRun } from '../lib/timing-record.js';
import { SWEEP_FLAT_AT_LEAST, SWEEP_LIMIT_ASKED, sweepWhat } from '../lib/timings.js';
import { keepStopped } from './stuck-verdicts.js';

export interface Leftovers { containers: boolean; disk: string }

export const MACHINE_LEFTOVERS: Leftovers = { containers: true, disk: DISK_TESTS };

export const SWEEP_RECORD = 'what gone test runs left';

export async function sweepUnderLimit(run: TestRun, leftovers: Leftovers, env: NodeJS.ProcessEnv = process.env, limitClock?: () => number): Promise<void> {
  const limit = limitAsked(SWEEP_LIMIT_ASKED, env[SWEEP_LIMIT_ASKED]);
  const usual = usualOfRun(env);
  const started = performance.now();
  const watch = watchStuck({
    watched: { what: () => sweepWhat(setupStepNow()), usual: () => usual('sweep', SWEEP_RECORD), flatAtLeast: SWEEP_FLAT_AT_LEAST, ...(limit ? { limit } : {}) },
    roots: () => [process.pid],
    clock: limitClock,
    say: (line) => { process.stderr.write(`\n${line}\n`); },
    ended: (ended) => {
      const told = withHeldOpen(ended);
      process.stderr.write(`\n${stuckSaid(told)}\n`);
      keepStopped(env, `sweep: ${SWEEP_RECORD}`, told);
      process.exit(1);
    },
  });
  try {
    await sweepGoneRuns(run, { containers: leftovers.containers, alsoIn: [leftovers.disk] }, terminalReporter({ write: (text: string) => process.stderr.write(text) }));
  } finally {
    watch.stop();
  }
  keepTook(env, 'sweep', SWEEP_RECORD, (performance.now() - started) / 1000);
}
