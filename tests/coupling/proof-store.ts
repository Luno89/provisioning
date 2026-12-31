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

function textUnlessGone(file: string): string | undefined {
  try {
    return readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
}

export function* eachProof(store: string, of?: readonly string[]): Generator<KeptProof, void> {
  if (!existsSync(store)) return;
  const named = of?.map((test) => `${recordName(test)}.`);
  for (const name of readdirSync(store).filter((one) => one.endsWith('.json') && (named === undefined || named.some((start) => one.startsWith(start))))) {
    const text = textUnlessGone(join(store, name));
    if (text !== undefined) yield JSON.parse(text) as KeptProof;
  }
}

export const proofsIn = (store: string, of?: readonly string[]): KeptProof[] => [...eachProof(store, of)];

export const KEPT_BY = 'kept-by';

interface KeptBy { by: string; records: Record<string, { test: string; at: string }> }

const keptByFile = (store: string, by: string): string => join(store, KEPT_BY, `${createHash('sha256').update(by).digest('hex').slice(0, 16)}.json`);

function keepers(store: string): KeptBy[] {
  const folder = join(store, KEPT_BY);
  return existsSync(folder) ? readdirSync(folder).filter((name) => name.endsWith('.json')).map((name) => JSON.parse(readFileSync(join(folder, name), 'utf8')) as KeptBy) : [];
}

export function keepProofs(store: string, proofs: readonly KeptProof[], by: string, keep = KEPT_PER_TEST): void {
  mkdirSync(join(store, KEPT_BY), { recursive: true });
  const others = keepers(store).filter((one) => one.by !== by);
  const mine: KeptBy = keepers(store).find((one) => one.by === by) ?? { by, records: {} };
  for (const proof of proofs) {
    const name = `${recordName(proof.test)}.${digestOf(proof)}.json`;
    writeWhole(join(store, name), proof);
    mine.records[name] = { test: proof.test, at: proof.at };
  }
  const byTest = new Map<string, Array<{ name: string; at: string }>>();
  for (const [name, { test, at }] of Object.entries(mine.records)) byTest.set(test, [...(byTest.get(test) ?? []), { name, at }]);
  for (const kept of byTest.values()) {
    for (const old of kept.sort((a, b) => b.at.localeCompare(a.at)).slice(keep)) {
      delete mine.records[old.name];
      if (!others.some((one) => one.records[old.name] !== undefined)) rmSync(join(store, old.name), { force: true });
    }
  }
  writeWhole(keptByFile(store, by), mine);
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
