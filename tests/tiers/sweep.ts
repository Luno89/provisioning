import { DISK_TESTS, type TestRun } from '@koala/environments';
import { setupStepNow, sweepGoneRuns } from '@koala/environments/testing';
import { terminalReporter } from '@koala/provision';
import { sweepLimitAsked, sweepStoppedLine, SWEEP_LIMIT_ASKED } from '../lib/timings.js';

export interface Leftovers { containers: boolean; disk: string }

export const MACHINE_LEFTOVERS: Leftovers = { containers: true, disk: DISK_TESTS };

export async function sweepUnderLimit(run: TestRun, leftovers: Leftovers, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const seconds = sweepLimitAsked(env[SWEEP_LIMIT_ASKED]);
  const limit = setTimeout(() => {
    process.stderr.write(`\n${sweepStoppedLine(seconds, setupStepNow())}\n`);
    process.exit(1);
  }, seconds * 1000);
  try {
    await sweepGoneRuns(run, { containers: leftovers.containers, alsoIn: [leftovers.disk] }, terminalReporter({ write: (text: string) => process.stderr.write(text) }));
  } finally {
    clearTimeout(limit);
  }
}
