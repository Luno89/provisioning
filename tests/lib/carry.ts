import { bytes } from '@koala/provision';
import type { KeptBy } from '../coupling/proof-store.js';
import type { GateRecord } from './gates.js';
import type { Timed } from './timings.js';

const GITHUB_FILE = { recommended: 50_000_000, taken: 100_000_000 } as const;

export interface Cut { name: string; from: number; size: number }
export interface Part { name: string; size: number; sha256: string }
export interface Archive { name: string; parts: Part[] }
export interface Manifest { commit: string; archives: Archive[] }

export const MANIFEST = 'manifest.json';

export const partsOf = (name: string, size: number, each: number = GITHUB_FILE.recommended): Cut[] =>
  Array.from({ length: Math.ceil(size / each) }, (_, index) => ({ name: `${name}.part${String(index).padStart(2, '0')}`, from: index * each, size: Math.min(each, size - index * each) }));

export function overLimit(files: ReadonlyArray<{ name: string; size: number }>, limit: number = GITHUB_FILE.taken): string | undefined {
  const over = files.find((file) => file.size > limit);
  return over && `${over.name} is ${bytes(over.size)}, past the ${bytes(limit)} a file may be on GitHub`;
}

export function branchFor(date: string, taken: readonly string[]): string {
  const first = `carry/${date}`;
  let branch = first;
  for (let next = 2; taken.includes(branch); next += 1) branch = `${first}-${next}`;
  return branch;
}

export const treeLines = (files: ReadonlyArray<{ name: string; blob: string }>): string => files.map(({ name, blob }) => `100644 blob ${blob}\t${name}\n`).join('');

export function manifestFrom(text: string): Manifest {
  const manifest = JSON.parse(text) as Partial<Manifest>;
  if (!manifest.commit || !manifest.archives?.length || manifest.archives.some((archive) => !archive.parts?.length)) throw new Error(`${MANIFEST} names no archives with their parts, so what came cannot be checked`);
  return { commit: manifest.commit, archives: manifest.archives };
}

export function brokenPart(manifest: Manifest, came: ReadonlyMap<string, string>): string | undefined {
  for (const { name, sha256 } of manifest.archives.flatMap((archive) => archive.parts)) {
    const found = came.get(name);
    if (found === undefined) return `${name} is missing`;
    if (found !== sha256) return `${name} is not as it was packed: its checksum is ${found}, and ${sha256} was recorded`;
  }
  return undefined;
}

export type Kind = 'proof' | 'keep list' | 'gate record' | 'passes' | 'times' | 'rehearsed root' | 'note';

const KINDS: ReadonlyArray<[RegExp, Kind]> = [
  [/^koala-coupling\/proofs\/[^/]+\.[0-9a-f]{16}\.json$/, 'proof'],
  [/^koala-coupling\/proofs\/kept-by\/[0-9a-f]{16}\.json$/, 'keep list'],
  [/^koala-gates\/[0-9a-f]{40}\.json$/, 'gate record'],
  [/^koala-gates\/passed\/[0-9a-f]{32}\.jsonl$/, 'passes'],
  [/^koala-gates\/timings\.jsonl$/, 'times'],
  [/^koala-gates\/rehearsed-root\.json$/, 'rehearsed root'],
  [/^claude-notes\/(memory|plans\/[^/]+-drafts)\/(?!(.*\/)?\.\.(\/|$)).+$/, 'note'],
];

export const kindOf = (path: string): Kind | undefined => KINDS.find(([shape]) => shape.test(path))?.[1];

const NOT_RUN = 'not run: ';

export function withoutFailureWords(text: string): string {
  const record = JSON.parse(text) as GateRecord;
  if (!record.failed) return text;
  const failed = record.failed.map((step) => ({ ...step, why: step.why.map((why) => (why.startsWith(NOT_RUN) ? `${NOT_RUN}the reason was left on the computer it ran on` : 'what it printed was left on the computer it ran on')) }));
  return `${JSON.stringify({ ...record, failed }, null, 2)}\n`;
}

export type Joined = { keep: true } | { write: string } | { refused: string };

const later = (here: string, brought: string): Joined =>
  ((JSON.parse(brought) as { at: string }).at > (JSON.parse(here) as { at: string }).at ? { write: brought } : { keep: true });

const rowsOf = (text: string): string[] => text.split('\n').filter(Boolean);

function rowsJoined(here: string, brought: string, inOrder: (rows: string[]) => string[]): Joined {
  const own = rowsOf(here);
  const held = new Set(own);
  const added = rowsOf(brought).filter((row) => !held.has(row));
  return added.length === 0 ? { keep: true } : { write: `${inOrder([...own, ...added]).join('\n')}\n` };
}

const byTime = (rows: string[]): string[] =>
  rows.map((row) => ({ row, at: (JSON.parse(row) as Timed).at })).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)).map(({ row }) => row);

function listsJoined(here: string, brought: string): Joined {
  const own = JSON.parse(here) as KeptBy;
  const other = JSON.parse(brought) as KeptBy;
  if (own.by !== other.by) return { refused: `it keeps proofs for ${own.by} here and for ${other.by} there, which no one list can` };
  const added = Object.entries(other.records).filter(([name, { at }]) => at > (own.records[name]?.at ?? ''));
  return added.length === 0 ? { keep: true } : { write: `${JSON.stringify({ by: own.by, records: { ...own.records, ...Object.fromEntries(added) } })}\n` };
}

export function joined(kind: Kind, here: string, brought: string): Joined {
  if (here === brought) return { keep: true };
  switch (kind) {
    case 'proof':
    case 'rehearsed root': return later(here, brought);
    case 'keep list': return listsJoined(here, brought);
    case 'times': return rowsJoined(here, brought, byTime);
    case 'passes': return rowsJoined(here, brought, (rows) => rows);
    case 'gate record': return withoutFailureWords(here) === brought
      ? { keep: true }
      : { refused: 'the two computers recorded different runs of this commit, and one record made of both would claim a run neither made' };
    case 'note': return { refused: 'the two differ, and only you can join them' };
  }
}
