import { resolve } from 'node:path';
import { bytes, localCommands } from '@koala/provision';
import { DISK_TESTS } from '@koala/environments';
import { leftoversStep } from '@koala/environments/testing';
import { thisRun } from '../tiers/run-stamp.js';
import { MACHINE_LEFTOVERS, sweepUnderLimit } from '../tiers/sweep.js';
import { sweepBuildCacheLines } from './build-cache.js';
import { sweepBuiltImages, sweptReport } from './built-images.js';
import { DEV_REGISTRY, sweepDevRegistry, type RegistryPlace } from './dev-registry.js';
import { sweepSnapshotLines } from './vm-snapshots.js';
import { roomOn, WATCHED_MOUNTS, type Room } from './worktree-sweep.js';

export interface SweepPart { what: string; sweep: () => Promise<string[]> }
export interface SweptLeftovers { lines: string[]; unswept: string[] }

export async function sweepParts(parts: readonly SweepPart[]): Promise<SweptLeftovers> {
  const swept: SweptLeftovers = { lines: [], unswept: [] };
  for (const { what, sweep } of parts) {
    try {
      swept.lines.push(...await sweep());
    } catch (error) {
      swept.lines.push(`${what}: not swept, ${error instanceof Error ? error.message : String(error)}`);
      swept.unswept.push(what);
    }
  }
  return swept;
}

async function sweepTestRuns(dryRun: boolean): Promise<string[]> {
  const run = await thisRun(process.env);
  const found = await leftoversStep(run, { containers: MACHINE_LEFTOVERS.containers, alsoIn: [DISK_TESTS] }).check({ commands: localCommands(process.env) });
  if (found.done) return ['no gone test run left anything'];
  if (!dryRun) await sweepUnderLimit(run, MACHINE_LEFTOVERS);
  return [`${dryRun ? 'would remove' : 'removed'} what no test run going now uses: ${found.why}`];
}

export const sweepLeftovers = (repo: string, dryRun: boolean, registry: RegistryPlace = DEV_REGISTRY): Promise<SweptLeftovers> => sweepParts([
  { what: 'the images Koala built here', sweep: async () => sweptReport(await sweepBuiltImages(repo, dryRun), dryRun) },
  { what: 'the build steps newer builds replaced', sweep: () => sweepBuildCacheLines(repo, dryRun) },
  { what: 'the dev stack\'s registry', sweep: () => sweepDevRegistry(repo, dryRun, registry) },
  { what: 'the VM disks Koala made here', sweep: () => sweepSnapshotLines(repo, dryRun) },
  { what: 'what gone test runs left', sweep: () => sweepTestRuns(dryRun) },
]);

export const roomSaid = (before: readonly Room[], after: readonly Room[]): string[] =>
  after.map((now) => `${now.mount}: ${bytes(before.find((one) => one.mount === now.mount)!.available)} free when it began, ${bytes(now.available)} free now of ${bytes(now.size)}`);

export interface SweepSaying { say?: (line: string) => void; room?: () => Room[]; sweep?: (repo: string, dryRun: boolean) => Promise<SweptLeftovers> }

export async function sweptAfter<T>(run: string, repo: string, work: () => Promise<T>, { say = console.log, room = () => roomOn(WATCHED_MOUNTS), sweep = sweepLeftovers }: SweepSaying = {}): Promise<T> {
  const before = room();
  try {
    return await work();
  } finally {
    const { lines } = await sweep(repo, false);
    say(`\n━━ what this ${run} leaves on the disk: only what Koala still uses or would have to download again`);
    for (const line of [...lines, ...roomSaid(before, room())]) say(`  ${line}`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const before = roomOn(WATCHED_MOUNTS);
  const { lines, unswept } = await sweepLeftovers(process.cwd(), process.argv.includes('--dry-run'));
  for (const line of [...lines, ...roomSaid(before, roomOn(WATCHED_MOUNTS))]) console.log(line);
  if (unswept.length > 0) process.exitCode = 1;
}
