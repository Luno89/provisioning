import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { aliveNow, type ProcessId } from '@koala/environments/run';
import type { Ran } from './collect.js';
import type { KeptProof, StagedRun } from './proofs.js';
import { readRan } from './ran-record.js';
import { LOCKS, ownerOfTag, RUN_ENDED, type RunEnded } from './staged.js';
import { versionsOf } from './versions.js';

export const KEPT_PER_TEST = 8;

const recordName = (test: string): string => test.replace(/[^A-Za-z0-9.-]+/g, '_');

const digestOf = (proof: KeptProof): string => createHash('sha256')
  .update(JSON.stringify([proof.testHash ?? '', Object.entries(proof.files).sort(([a], [b]) => a.localeCompare(b))]))
  .digest('hex')
  .slice(0, 16);

export function stageLock(dir: string, lock: string, pins: string): string {
  const hash = createHash('sha256').update(lock).update(pins).digest('hex').slice(0, 16);
  const file = join(dir, LOCKS, `${hash}.json`);
  if (!existsSync(file)) {
    mkdirSync(join(dir, LOCKS), { recursive: true });
    const writing = `${file}.${process.pid}`;
    writeFileSync(writing, JSON.stringify(versionsOf(lock, pins)));
    renameSync(writing, file);
  }
  return hash;
}

const writeWhole = (file: string, value: unknown): void => {
  const writing = `${file}.${process.pid}`;
  writeFileSync(writing, `${JSON.stringify(value)}\n`);
  renameSync(writing, file);
};

export function proofsIn(store: string, of?: readonly string[]): KeptProof[] {
  if (!existsSync(store)) return [];
  const named = of?.map((test) => `${recordName(test)}.`);
  return readdirSync(store).filter((name) => name.endsWith('.json') && (named === undefined || named.some((start) => name.startsWith(start)))).map((name) => JSON.parse(readFileSync(join(store, name), 'utf8')) as KeptProof);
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

export interface NeverEnded { folder: string; pid?: number }

export interface Staging { runs: StagedRun[]; ended: string[]; going: string[]; neverEnded: NeverEnded[] }

function versionsRan(dir: string, test: string, parts: readonly Ran[]): Record<string, string> {
  const lock = parts.map((part) => part.lock).find((one) => one !== undefined);
  if (lock === undefined) return {};
  const file = join(dir, LOCKS, `${lock}.json`);
  if (!existsSync(file)) throw new Error(`${test} ran with lockfile ${lock}, which ${file} does not hold`);
  return JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>;
}

export type StagedFolders = Omit<Staging, 'runs'>;

export type Running = (owner: ProcessId) => boolean;

export function stagedFolders(dir: string, running: Running = aliveNow): StagedFolders {
  const found: StagedFolders = { ended: [], going: [], neverEnded: [] };
  if (!existsSync(dir)) return found;
  for (const tag of readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory() && entry.name !== LOCKS).map((entry) => entry.name).sort()) {
    const folder = join(dir, tag);
    const owner = ownerOfTag(tag);
    const saidEnded = (): boolean => existsSync(join(folder, RUN_ENDED));
    if (saidEnded()) found.ended.push(folder);
    else if (owner !== undefined && running(owner)) found.going.push(folder);
    else if (saidEnded()) found.ended.push(folder);
    else found.neverEnded.push(owner === undefined ? { folder } : { folder, pid: owner.pid });
  }
  return found;
}

export const runsEnded = (dir: string, folder: string): StagedRun[] =>
  runsIn(dir, partsIn(folder), JSON.parse(readFileSync(join(folder, RUN_ENDED), 'utf8')) as RunEnded);

const partsSay = (ran: readonly Ran[], test: string): string | undefined => ran.map((part) => part.hashes?.[test]).find((one) => one !== undefined);

export const runsNeverEnded =(dir: string, folder: string): StagedRun[] => {
  const parts = partsIn(folder);
  const hashes: Record<string, string> = {};
  for (const [test, ran] of parts) {
    const hash = partsSay(ran, test);
    if (hash !== undefined) hashes[test] = hash;
  }
  return runsIn(dir, parts, { at: statSync(folder).mtime.toISOString(), results: {}, hashes });
};

function partsIn(folder: string): Map<string, Ran[]> {
  const parts = new Map<string, Ran[]>();
  for (const name of readdirSync(folder).filter((one) => one.endsWith('.json')).sort()) {
    const part = readRan(join(folder, name));
    parts.set(part.testFile, [...(parts.get(part.testFile) ?? []), part]);
  }
  return parts;
}

function runsIn(dir: string, parts: ReadonlyMap<string, Ran[]>, ended: RunEnded): StagedRun[] {
  const runs: StagedRun[] = [];
  for (const test of [...new Set([...parts.keys(), ...Object.keys(ended.results)])].sort()) {
    const ranBy = parts.get(test)?.find((part) => part.ranBy !== undefined)?.ranBy;
    const state = ended.results[test] ?? (ranBy === undefined ? undefined : ended.results[ranBy]);
    if (state === 'skipped') continue;
    const ran = parts.get(test) ?? [];
    const testHash = ranBy === undefined ? ended.hashes?.[test] : partsSay(ran, test);
    runs.push({ test, at: ended.at, passed: state === 'passed', parts: ran, versions: versionsRan(dir, test, ran), ...(testHash === undefined ? {} : { testHash }), ...(state === undefined ? { unfinished: true as const } : {}) });
  }
  return runs;
}

export function stagedIn(dir: string, running: Running = aliveNow): Staging {
  const { ended, going, neverEnded } = stagedFolders(dir, running);
  return { runs: [...ended.flatMap((folder) => runsEnded(dir, folder)), ...neverEnded.flatMap(({ folder }) => runsNeverEnded(dir, folder))], ended, going, neverEnded };
}

export function writeRunEnded(dir: string, ended: RunEnded): void {
  mkdirSync(dir, { recursive: true });
  writeWhole(join(dir, RUN_ENDED), ended);
}
