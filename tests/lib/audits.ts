import { execFileSync } from 'node:child_process';
import { basename, dirname } from 'node:path';
import { withoutLayer } from './timings.js';

export const AUDITS_DIR = 'tests/audits';
export const FAILURES_FILE = 'tests/test-failures.json';
export const AUDIT_AFTER = 2;

export interface Failure {
  at: string;
  why?: string;
  stuck?: true;
  branch?: string;
  commit?: string;
  passed?: string;
}

export type Failures = Record<string, Failure[]>;

export const auditFileOf = (name: string): string => `${AUDITS_DIR}/${name.replace(/^tests\//, '').replace(/[^A-Za-z0-9.-]+/g, '_')}.md`;

export function ledgerCheckoutOf(commonDir: string): string {
  if (basename(commonDir) !== '.git') throw new Error(`the repository at ${commonDir} has no checkout of its own to keep the ledger of runs in`);
  return dirname(commonDir);
}

export const ledgerCheckout = (from: string): string =>
  ledgerCheckoutOf(execFileSync('git', ['-C', from, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' }).trim());

export function withFailure(failures: Failures, name: string, failure: Failure): Failures {
  return { ...failures, [name]: [...(failures[name] ?? []), failure] };
}

export function auditOwed(failed: readonly Failure[], auditedAt: string | undefined): boolean {
  const since = auditedAt ? failed.filter(({ at }) => Date.parse(at) > Date.parse(auditedAt)) : failed;
  return since.length >= AUDIT_AFTER;
}

const latest = (times: readonly (string | undefined)[]): string | undefined =>
  times.filter((time): time is string => time !== undefined).sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1);

export function owedAudits(failures: Failures, auditedAt: (name: string) => string | undefined): string[] {
  const lastFailed = (name: string): number => Date.parse(latest((failures[name] ?? []).map(({ at }) => at)) ?? '');
  const ofTest = new Map<string, string[]>();
  for (const name of Object.keys(failures)) ofTest.set(withoutLayer(name), [...(ofTest.get(withoutLayer(name)) ?? []), name]);
  return [...ofTest.values()]
    .filter((names) => auditOwed(names.flatMap((name) => failures[name] ?? []), latest(names.map(auditedAt))))
    .map((names) => [...names].sort((a, b) => lastFailed(a) - lastFailed(b)).at(-1)!)
    .sort();
}

export function auditRefusal(owed: readonly string[]): string | undefined {
  if (owed.length === 0) return undefined;
  return `${owed.length === 1 ? 'this has' : 'these have'} failed ${AUDIT_AFTER} times since ${owed.length === 1 ? 'its' : 'their'} last audit, and a test that fails twice means the code under it is unreliable: ${owed.join(', ')}. Audit the code (races, polling, timers, shared state, unawaited work), research how it should be built, fix it, and commit what you found as ${owed.map(auditFileOf).join(', ')} with the fix.`;
}

const HELD: Readonly<Record<'release' | 'soak', string>> = {
  release: 'nothing is released',
  soak: 'the commit is not marked soaked, so no release is cut from it',
};

export function auditHolds(lane: 'ship' | 'soak' | 'release', owed: readonly string[]): string | undefined {
  const refused = auditRefusal(owed);
  if (lane === 'ship' || refused === undefined) return undefined;
  return `${HELD[lane]}: ${refused}`;
}
