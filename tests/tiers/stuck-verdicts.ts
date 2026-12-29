import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { withFailure, type Failure, type Failures } from '../lib/audits.js';
import { stuckSaid, type Ended } from '../lib/stuck-watch.js';

export interface Stopped { name: string; ended: Ended; worker: boolean }

const VERDICTS = Symbol.for('koala.stuckVerdicts');

type Holder = Record<typeof VERDICTS, Stopped[] | undefined>;

export const stoppedThisRun = (): Stopped[] => ((globalThis as unknown as Holder)[VERDICTS] ??= []);

export const failureOf = (ended: Ended, at: string): Failure => ({ at, why: stuckSaid(ended), ...(ended.how === 'stuck' ? { stuck: true as const } : {}) });

export const GATE_FAILURES = 'KOALA_GATE_FAILURES';

export function keepStopped(env: NodeJS.ProcessEnv, name: string, ended: Ended): void {
  const names = env.KOALA_FAILED_NAMES;
  if (names) appendFileSync(names, `${stuckSaid(ended)}\n`);
  const file = env[GATE_FAILURES];
  if (!file) return;
  const failures: Failures = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as Failures : {};
  writeFileSync(file, `${JSON.stringify(withFailure(failures, name, failureOf(ended, new Date().toISOString())), null, 1)}\n`);
}
