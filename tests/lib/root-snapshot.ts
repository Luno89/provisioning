import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { VmIdentity } from './disposable-vm.js';
import { locked, readIfThere } from './file-lock.js';

export interface RootInputs {
  env: Record<string, string>;
  composeEnv: Record<string, string>;
  backendEnv: Record<string, string>;
}

export type BootstrapFiles = Record<string, string>;

export interface RootSnapshot {
  commit: string;
  files: BootstrapFiles;
  inputs: RootInputs;
  setupCode: string;
  identity: VmIdentity;
  at: string;
}

const NAMED_CHANGES = 5;

const sorted = (values: Record<string, string>): [string, string][] => Object.entries(values).sort(([a], [b]) => a.localeCompare(b));
const canonical = (inputs: RootInputs): string => JSON.stringify([sorted(inputs.env), sorted(inputs.composeEnv), sorted(inputs.backendEnv)]);
const hashOf = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 12);

export function filesOfInputs(tree: Readonly<Record<string, string>>, inputs: readonly string[]): BootstrapFiles {
  const missing = inputs.filter((path) => tree[path] === undefined);
  if (missing.length) throw new Error(`bootstrap reads ${missing.join(', ')}, which the commit under test does not hold`);
  return Object.fromEntries(inputs.map((path) => [path, tree[path]!]));
}

export const snapshotFilesKey = (files: BootstrapFiles): string => hashOf(JSON.stringify(sorted(files)));

export function rootSnapshotKey(files: BootstrapFiles, inputs: RootInputs): string {
  return `${snapshotFilesKey(files)}-${hashOf(canonical(inputs))}`;
}

function changesBetween(kept: BootstrapFiles, now: BootstrapFiles): string[] {
  const paths = [...new Set([...Object.keys(kept), ...Object.keys(now)])].sort();
  return paths.flatMap((path) => {
    if (kept[path] === undefined) return [`${path} is new`];
    if (now[path] === undefined) return [`${path} is gone`];
    return kept[path] === now[path] ? [] : [`${path} changed`];
  });
}

function parsed(recorded: string): Partial<RootSnapshot> {
  try {
    return JSON.parse(recorded) as Partial<RootSnapshot>;
  } catch (err) {
    throw new Error(`the root snapshot's record cannot be read, so which commit it is cannot be told: ${(err as Error).message}`);
  }
}

function checked(record: Partial<RootSnapshot>): RootSnapshot {
  if (!record.commit) throw new Error('the root snapshot\'s record names no commit, so which commit it is cannot be told');
  if (!record.files) throw new Error('the root snapshot\'s record names no files bootstrap read, so whether it fits the commit under test cannot be told');
  if (!record.setupCode) throw new Error('the root snapshot\'s record names no setup code, so its root cannot be signed up to');
  if (!record.identity?.privateKey || !record.identity.macs) throw new Error('the root snapshot\'s record keeps no key or network addresses of the root it was made from, so a copy of it cannot be reached');
  return record as RootSnapshot;
}

function whyNotFrom(record: RootSnapshot, files: BootstrapFiles, inputs: RootInputs): string | undefined {
  const changes = changesBetween(record.files, files);
  const of = record.commit.slice(0, 12);
  if (changes.length) {
    const named = changes.slice(0, NAMED_CHANGES).join(', ');
    const more = changes.length > NAMED_CHANGES ? ` and ${changes.length - NAMED_CHANGES} more` : '';
    return `bootstrap's inputs changed since the snapshot of ${of}: ${named}${more}`;
  }
  if (!record.inputs || canonical(record.inputs) !== canonical(inputs)) return `the snapshot of ${of} was bootstrapped with other inputs than this suite gives`;
  return undefined;
}

export function snapshotVerdict(recorded: string | undefined, files: BootstrapFiles, inputs: RootInputs, others: readonly string[]): { use: RootSnapshot } | { rebuild: string } {
  if (recorded !== undefined) {
    const record = checked(parsed(recorded));
    const why = whyNotFrom(record, files, inputs);
    return why === undefined ? { use: record } : { rebuild: why };
  }
  const newest = others.map(parsed).sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''))[0];
  if (newest === undefined) return { rebuild: 'no root is bootstrapped yet' };
  if (newest.files === undefined) return { rebuild: `the snapshot of ${(newest.commit ?? 'an unnamed commit').slice(0, 12)} was keyed by its commit, not by the files bootstrap reads` };
  const record = checked(newest);
  const why = whyNotFrom(record, files, inputs);
  if (why === undefined) throw new Error(`the snapshot of ${record.commit.slice(0, 12)} has the same bootstrap files and inputs but is kept under another key, so the key is not made from them alone`);
  return { rebuild: why };
}

export interface BootstrappedRoot { disk: string; record: RootSnapshot }

const SNAPSHOT_RECORD = /^lab-root-([0-9a-f]{12})-[0-9a-f]{12}\.json$/;

export async function rootSnapshot(cache: string, commit: string, files: BootstrapFiles, inputs: RootInputs, say: (line: string) => void, bootstrap: (into: string) => Promise<{ setupCode: string; identity: VmIdentity }>): Promise<BootstrappedRoot> {
  mkdirSync(cache, { recursive: true });
  const key = rootSnapshotKey(files, inputs);
  const disk = join(cache, `lab-root-${key}.qcow2`);
  const recordFile = join(cache, `lab-root-${key}.json`);
  return locked(join(cache, `lab-root-${key}.lock`), `root bootstrapped with the inputs of ${commit.slice(0, 12)}`, async () => {
    const others = readdirSync(cache).filter((file) => SNAPSHOT_RECORD.test(file) && file !== `lab-root-${key}.json`).map((file) => readIfThere(join(cache, file))).filter((text): text is string => text !== undefined);
    const verdict = snapshotVerdict(existsSync(disk) ? readIfThere(recordFile) : undefined, files, inputs, others);
    if ('use' in verdict) {
      const on = verdict.use.commit === commit ? `${commit.slice(0, 12)}, the commit under test` : `${verdict.use.commit.slice(0, 12)}, which reads the same bootstrap inputs as ${commit.slice(0, 12)}`;
      say(`root boots from its snapshot, bootstrapped from ${on}, at ${verdict.use.at}`);
      return { disk, record: verdict.use };
    }
    say(`root is bootstrapped from ${commit.slice(0, 12)} and kept as a snapshot: ${verdict.rebuild}`);
    rmSync(disk, { force: true });
    rmSync(recordFile, { force: true });
    const { setupCode, identity } = await bootstrap(`${disk}.partial`);
    const record: RootSnapshot = { commit, files, inputs, setupCode, identity, at: new Date().toISOString() };
    renameSync(`${disk}.partial`, disk);
    writeFileSync(recordFile, JSON.stringify(record, null, 2));
    const filesPart = key.split('-')[0]!;
    for (const older of readdirSync(cache).filter((file) => file.startsWith('lab-root-') && !file.startsWith(`lab-root-${filesPart}-`) && !file.endsWith('.lock'))) rmSync(join(cache, older), { force: true });
    return { disk, record };
  });
}
