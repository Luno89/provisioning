import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Ran } from './collect.js';
import type { KeptProof, StagedRun } from './proofs.js';
import { readRan } from './ran-record.js';
import { LOCKS, RUN_ENDED, type RunEnded } from './staged.js';

export const KEPT_PER_TEST = 8;

const recordName = (test: string): string => test.replace(/[^A-Za-z0-9.-]+/g, '_');

const digestOf = (proof: KeptProof): string => createHash('sha256')
  .update(JSON.stringify([proof.testHash ?? '', Object.entries(proof.files).sort(([a], [b]) => a.localeCompare(b))]))
  .digest('hex')
  .slice(0, 16);

export function lockVersions(lock: string): Record<string, string> {
  const packages = (JSON.parse(lock) as { packages?: Record<string, { version?: string }> }).packages ?? {};
  const found: Record<string, string> = {};
  for (const [key, entry] of Object.entries(packages)) {
    const name = key.startsWith('node_modules/') ? key.slice('node_modules/'.length) : undefined;
    if (name === undefined || name.includes('node_modules/') || entry.version === undefined) continue;
    found[name] = entry.version;
  }
  return found;
}

export function stageLock(dir: string, lock: string): string {
  const hash = createHash('sha256').update(lock).digest('hex').slice(0, 16);
  const file = join(dir, LOCKS, `${hash}.json`);
  if (!existsSync(file)) {
    mkdirSync(join(dir, LOCKS), { recursive: true });
    const writing = `${file}.${process.pid}`;
    writeFileSync(writing, JSON.stringify(lockVersions(lock)));
    renameSync(writing, file);
  }
  return hash;
}

const writeWhole = (file: string, value: unknown): void => {
  const writing = `${file}.${process.pid}`;
  writeFileSync(writing, `${JSON.stringify(value)}\n`);
  renameSync(writing, file);
};

export function proofsIn(store: string): KeptProof[] {
  if (!existsSync(store)) return [];
  return readdirSync(store).filter((name) => name.endsWith('.json')).map((name) => JSON.parse(readFileSync(join(store, name), 'utf8')) as KeptProof);
}

export function keepProofs(store: string, proofs: readonly KeptProof[], keep = KEPT_PER_TEST): void {
  mkdirSync(store, { recursive: true });
  for (const proof of proofs) writeWhole(join(store, `${recordName(proof.test)}.${digestOf(proof)}.json`), proof);
  const tests = new Set(proofs.map((proof) => proof.test));
  const byTest = new Map<string, Array<{ name: string; at: string }>>();
  for (const name of readdirSync(store).filter((one) => one.endsWith('.json'))) {
    const proof = JSON.parse(readFileSync(join(store, name), 'utf8')) as KeptProof;
    if (tests.has(proof.test)) byTest.set(proof.test, [...(byTest.get(proof.test) ?? []), { name, at: proof.at }]);
  }
  for (const kept of byTest.values()) {
    for (const old of kept.sort((a, b) => b.at.localeCompare(a.at)).slice(keep)) rmSync(join(store, old.name), { force: true });
  }
}

export interface Staging { runs: StagedRun[]; ended: string[]; going: string[] }

function versionsOf(dir: string, test: string, parts: readonly Ran[]): Record<string, string> {
  const lock = parts.map((part) => part.lock).find((one) => one !== undefined);
  if (lock === undefined) return {};
  const file = join(dir, LOCKS, `${lock}.json`);
  if (!existsSync(file)) throw new Error(`${test} ran with lockfile ${lock}, which ${file} does not hold`);
  return JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>;
}

export function stagedIn(dir: string): Staging {
  const found: Staging = { runs: [], ended: [], going: [] };
  if (!existsSync(dir)) return found;
  for (const tag of readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory() && entry.name !== LOCKS).map((entry) => entry.name).sort()) {
    const folder = join(dir, tag);
    const endedFile = join(folder, RUN_ENDED);
    if (!existsSync(endedFile)) {
      found.going.push(folder);
      continue;
    }
    const ended = JSON.parse(readFileSync(endedFile, 'utf8')) as RunEnded;
    const parts = new Map<string, Ran[]>();
    for (const name of readdirSync(folder).filter((one) => one.endsWith('.json')).sort()) {
      const part = readRan(join(folder, name));
      parts.set(part.testFile, [...(parts.get(part.testFile) ?? []), part]);
    }
    const tests = [...new Set([...parts.keys(), ...Object.keys(ended.results)])].sort();
    for (const test of tests) {
      const ranBy = parts.get(test)?.find((part) => part.ranBy !== undefined)?.ranBy;
      const state = ended.results[test] ?? (ranBy === undefined ? undefined : ended.results[ranBy]);
      if (state === 'skipped') continue;
      const ran = parts.get(test) ?? [];
      found.runs.push({ test, at: ended.at, passed: state === 'passed', parts: ran, versions: versionsOf(dir, test, ran), ...(state === undefined ? { unfinished: true as const } : {}) });
    }
    found.ended.push(folder);
  }
  return found;
}

export function writeRunEnded(dir: string, ended: RunEnded): void {
  mkdirSync(dir, { recursive: true });
  writeWhole(join(dir, RUN_ENDED), ended);
}
