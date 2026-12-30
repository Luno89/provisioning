import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { bytes } from '@koala/provision';
import { bootstrapInputsOf } from './bootstrap-inputs.js';
import { lockHolder, readIfThere, running } from './file-lock.js';
import { snapshotFilesKey } from './root-snapshot.js';
import { VM_CACHE } from './vm-cache.js';
import { holderUnder, ownProcesses } from './worktree-sweep.js';

const DISK = /\.(qcow2|img)(\.partial)?$/;
const ROOT = /^lab-root-([0-9a-f]{12})-[0-9a-f]{12}\.qcow2$/;
const BASE = /^root-base-[0-9a-f]{16}\.qcow2$/;
const BLOCK = 512;

export interface VmDisk { file: string; size: number; why: string }
export interface SweptSnapshots { removed: VmDisk[]; kept: VmDisk[] }

const makerOf = (cache: string, file: string): number | undefined => {
  const made = file.replace(/\.partial$/, '');
  const lock = made.startsWith('lab-root-') ? made.replace(/\.qcow2$/, '.lock') : `${made}.lock`;
  return lockHolder(readIfThere(join(cache, lock)), running);
};

export async function sweepSnapshots(cache: string, filesKey: string, dryRun: boolean, shared = false): Promise<SweptSnapshots> {
  const swept: SweptSnapshots = { removed: [], kept: [] };
  if (!existsSync(cache)) return swept;
  const disks = readdirSync(cache).filter((file) => DISK.test(file)).sort().map((file) => ({ file, stat: statSync(join(cache, file)) }));
  const newestBase = disks.filter(({ file }) => BASE.test(file)).sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs)[0]?.file;
  const open = ownProcesses('/proc').paths;
  for (const { file, stat } of disks) {
    const verdict = (): { keep: string } | { remove: string } => {
      const root = ROOT.exec(file);
      const maker = makerOf(cache, file);
      if (maker !== undefined) return { keep: `process ${maker} is making it` };
      if (file.endsWith('.partial')) return { remove: 'what was making it was stopped before it was done' };
      if (root?.[1] === filesKey) return { keep: 'root bootstrapped from the files the head bootstraps from' };
      if (shared && BASE.test(file)) return { keep: 'every checkout shares it, and the run that builds a newer one removes it once none would use it' };
      if (file === newestBase) return { keep: 'the newest base root is bootstrapped on' };
      if (!root && !BASE.test(file)) return { keep: 'it was downloaded' };
      const holder = holderUnder(open, join(cache, file));
      if (holder) return { keep: `process ${holder.pid} ${holder.name} has it open` };
      return { remove: root ? 'root bootstrapped from files the head no longer has, so no suite starts from it again' : 'a newer base replaced it' };
    };
    const judged = verdict();
    const size = stat.blocks * BLOCK;
    if ('keep' in judged) {
      swept.kept.push({ file, size, why: judged.keep });
      continue;
    }
    if (!dryRun) rmSync(join(cache, file), { force: true });
    swept.removed.push({ file, size, why: judged.remove });
  }
  return swept;
}

export async function sweepVmDisks(own: string, shared: string, filesKey: string, dryRun: boolean): Promise<SweptSnapshots> {
  const [here, everywhere] = [await sweepSnapshots(own, filesKey, dryRun), await sweepSnapshots(shared, filesKey, dryRun, true)];
  return { removed: [...here.removed, ...everywhere.removed], kept: [...here.kept, ...everywhere.kept] };
}

export function snapshotReport(swept: SweptSnapshots, dryRun: boolean): string[] {
  const said = (one: VmDisk): string => `the VM disk ${one.file} (${bytes(one.size)}): ${one.why}`;
  return [
    ...swept.removed.map((one) => `${dryRun ? 'would remove' : 'removed'} ${said(one)}`),
    ...(swept.removed.length === 0 ? ['no VM disk Koala made here was replaced'] : []),
    ...swept.kept.map((one) => `kept ${said(one)}`),
  ];
}

export async function sweepSnapshotLines(repo: string, dryRun: boolean): Promise<string[]> {
  const head = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  return snapshotReport(await sweepVmDisks(join(repo, 'tests', '.vm-cache'), VM_CACHE, snapshotFilesKey(bootstrapInputsOf(repo, head)), dryRun), dryRun);
}
