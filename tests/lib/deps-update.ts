import { COOLING_OFF_DAYS, compareVersions, DAY_MS } from '../../apps/backend/src/platform/lib/dependency-rule.js';

export interface LockedCopy { version: string; bundled: boolean }
export interface Taken { line: string; version: string }

export const lineOf = (version: string): string => {
  const [major = '', minor = ''] = version.split('.');
  return major === '0' ? `0.${minor}` : major;
};

export const lineOfRange = (range: string): string => lineOf(range.replace(/^[\^~=v]+/, ''));

export const linesOverridesReach = (copies: readonly LockedCopy[]): string[] =>
  [...new Set(copies.filter((copy) => !copy.bundled).map((copy) => lineOf(copy.version)))].sort(compareVersions);

export function newestBefore(times: Record<string, string>, line: string, before: Date): { version: string; publishedAt: string } | undefined {
  return Object.entries(times)
    .filter(([version, at]) => /^\d+\.\d+\.\d+$/.test(version) && Date.parse(at) <= before.getTime() && lineOf(version) === line)
    .sort(([a], [b]) => compareVersions(b, a))
    .map(([version, publishedAt]) => ({ version, publishedAt }))[0];
}

const overrideKey = (name: string, line: string): string => `${name}@^${line}`;

export function overridesTaking(overrides: Record<string, string>, name: string, taken: readonly Taken[]): Record<string, string> {
  const replaced = new Set([name, ...taken.map(({ line }) => overrideKey(name, line))]);
  const kept = Object.entries(overrides).filter(([key]) => !replaced.has(key));
  const isLineOf = (key: string): boolean => key.startsWith(`${name}@^`);
  const lines = [...kept.filter(([key]) => isLineOf(key)), ...taken.map(({ line, version }): [string, string] => [overrideKey(name, line), `~${version}`])]
    .sort(([a], [b]) => compareVersions(b.slice(name.length + 2), a.slice(name.length + 2)));
  return Object.fromEntries([...kept.filter(([key]) => !isLineOf(key)), ...lines]);
}

export function beforeOf(args: readonly string[], now: Date): { before: Date; named: string[] } {
  const latest = new Date(now.getTime() - COOLING_OFF_DAYS * DAY_MS);
  const at = args.indexOf('--before');
  if (at < 0) return { before: latest, named: [...args] };
  const day = args[at + 1];
  if (!day) throw new Error('--before needs a day, as YYYY-MM-DD');
  const before = new Date(`${day}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(before.getTime())) throw new Error(`--before ${day} is not a day; give it as YYYY-MM-DD`);
  if (before.getTime() > latest.getTime()) throw new Error(`--before ${day} is later than ${latest.toISOString().slice(0, 10)}: a release is taken only once it is ${COOLING_OFF_DAYS} days old`);
  return { before, named: args.filter((_, index) => index !== at && index !== at + 1) };
}

const BUILDS = ['apps/local-agent/scripts/bundle-machine.mjs'];

export function updatePlan(named: readonly string[], declared: ReadonlySet<string>, before: Date): { forget: string[]; runs: string[][]; builds: string[] } {
  const flag = `--before=${before.toISOString()}`;
  if (named.length === 0) return { forget: [], runs: [['update', flag], ['ci']], builds: BUILDS };
  const forget = named.filter((name) => declared.has(name));
  const overridden = named.filter((name) => !declared.has(name));
  return {
    forget,
    runs: [...(forget.length > 0 ? [['install', flag]] : []), ...(overridden.length > 0 ? [['update', ...overridden, flag]] : []), ['ci']],
    builds: BUILDS,
  };
}

export interface LockEntry { version?: string | undefined; inBundle?: boolean | undefined; [field: string]: unknown }
export interface Lockfile { packages?: Record<string, LockEntry> | undefined; [field: string]: unknown }

export function withoutLockedCopies<Lock extends Lockfile>(lock: Lock, names: readonly string[]): Lock {
  const entries = Object.entries(lock.packages ?? {});
  const copies = entries.filter(([path, entry]) => !entry.inBundle && names.some((name) => path.endsWith(`node_modules/${name}`))).map(([path]) => path);
  const forgotten = (path: string): boolean => copies.some((copy) => path === copy || path.startsWith(`${copy}/`));
  return { ...lock, packages: Object.fromEntries(entries.filter(([path]) => !forgotten(path))) };
}
