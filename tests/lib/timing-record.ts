import { join, resolve } from 'node:path';
import { gatesDir } from './suite-contract.js';
import { eachTimingIn, keepTimings, TIMINGS_FILE, usualOf, type Timed, type TimedKind } from './timings.js';

const CHECKOUT = resolve(import.meta.dirname, '..', '..');

export const TIMINGS_KEPT = 'KOALA_GATE_TIMINGS';
export const TIMINGS_COMMIT = 'KOALA_GATE_COMMIT';

export const timingRecordOf = (repo: string): string => join(gatesDir(repo), TIMINGS_FILE);

export const timingRecord = (env: NodeJS.ProcessEnv): string => env[TIMINGS_KEPT] ?? timingRecordOf(CHECKOUT);

type Took = [commit: string, seconds: number];

export type UsualOf =(kind: TimedKind, name: string) => { seconds: number; runs: number } | undefined;

export function usualIn(file: () => string): UsualOf {
  let byKey: Map<string, Took[]> | undefined;
  const read = (): Map<string, Took[]> => {
    const rows = new Map<string, Took[]>();
    const commits = new Map<string, string>();
    eachTimingIn(file(), (row) => {
      const key = `${row.kind} ${row.name}`;
      const commit = commits.get(row.commit) ?? row.commit;
      commits.set(commit, commit);
      const kept = rows.get(key);
      if (kept) kept.push([commit, row.seconds]);
      else rows.set(key, [[commit, row.seconds]]);
    });
    return rows;
  };
  return (kind, name) => usualOf(((byKey ??= read()).get(`${kind} ${name}`) ?? []).map(([commit, seconds]): Timed => ({ at: '', commit, kind, name, seconds })), kind, name);
}

export const usualOfRun = (env: NodeJS.ProcessEnv): UsualOf => usualIn(() => timingRecord(env));

export function keepTook(env: NodeJS.ProcessEnv, kind: TimedKind, name: string, seconds: number): void {
  const file = env[TIMINGS_KEPT];
  const commit = env[TIMINGS_COMMIT];
  if (!file || !commit) return;
  keepTimings(file, [{ at: new Date().toISOString(), commit, kind, name, seconds }]);
}
