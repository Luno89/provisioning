import { readdirSync, readFileSync, readlinkSync, realpathSync, statfsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { here } from './processes.js';

export const MAIN = 'main';
export const WATCHED_MOUNTS = ['/', '/home'];
const REBUILT = /(^|\/)(node_modules|dist|cdktf\.out|\.gen|\.terraform|\.terraform-cache|\.ci-tools|\.stryker-tmp|\.coupling|test-results|playwright-report|blob-report)\/|^bin\/(terraform-providers|temporal-|mongod-)|^tests\/\.(vm-work|vm-logs)\/|\.log$/;
const LOW_FREE = 0.15;
const GIB = 1024 ** 3;

export interface Linked { path: string; head: string; branch?: string; locked?: string; prunable?: true }
export interface Swept {
  removed: { path: string; branch?: string }[];
  kept: { path: string; why: string }[];
  branches: { name: string; deleted: boolean; why?: string }[];
  pruned: string[];
  unreadable: string[];
}
export interface Room { mount: string; size: number; available: number }
interface Holder { pid: number; name: string }

export function linkedWorktrees(porcelain: string): Linked[] {
  const blocks = porcelain.split(/\n\n+/).map((block) => block.split('\n').filter(Boolean)).filter((lines) => lines.length > 0);
  return blocks.slice(1).map((lines) => {
    const field = (key: string) => {
      const line = lines.find((one) => one === key || one.startsWith(`${key} `));
      return line === undefined ? undefined : line.slice(key.length + 1);
    };
    const branch = field('branch');
    const locked = field('locked');
    return {
      path: field('worktree') ?? '',
      head: field('HEAD') ?? '',
      ...(branch === undefined ? {} : { branch: branch.replace(/^refs\/heads\//, '') }),
      ...(locked === undefined ? {} : { locked }),
      ...(field('prunable') === undefined ? {} : { prunable: true as const }),
    };
  });
}

export function sweepReport(swept: Swept): string[] {
  if (swept.removed.length + swept.kept.length + swept.pruned.length === 0) return ['no linked worktrees'];
  const branchOf = (name: string) => {
    const one = swept.branches.find((branch) => branch.name === name);
    if (!one) return '';
    return one.deleted ? `; branch ${name} deleted` : `; branch ${name} kept: ${one.why ?? ''}`;
  };
  return [
    ...swept.removed.map((one) => `removed ${one.path}: merged into ${MAIN} and clean${one.branch ? branchOf(one.branch) : ''}`),
    ...swept.pruned.map((path) => `pruned ${path}: its folder was already gone`),
    ...swept.kept.map((one) => `kept ${one.path}: ${one.why}`),
    ...(swept.unreadable.length === 0 ? [] : [`not checked: the kernel would not show the working folder and open files of ${swept.unreadable.join(', ')} without sudo, so a worktree only they hold would not be seen as in use`]),
  ];
}

export function headroomReport(rooms: Room[]): string[] {
  return rooms.flatMap((room) => {
    const share = room.available / room.size;
    const line = `${room.mount}: ${(room.available / GIB).toFixed(1)} GiB free of ${(room.size / GIB).toFixed(1)} GiB (${Math.round(share * 100)}%)`;
    if (share >= LOW_FREE) return [line];
    const kubelet = room.mount === '/'
      ? ' /var/lib/kubelet and Docker\'s images in /var/lib/containerd are on /, and kubelet evicts pods and taints the node with disk pressure when its filesystem falls under its eviction threshold (nodefs.available 10% by default). Free space before it does.'
      : '';
    return [line, `WARNING: ${room.mount} is under ${LOW_FREE * 100}% free.${kubelet}`];
  });
}

async function git(dir: string, ...args: string[]): Promise<{ code: number; out: string; err: string }> {
  const run = await here.run({ command: 'git', args: ['-C', dir, ...args] });
  return { code: run.code, out: run.stdout.trim(), err: run.stderr.trim() };
}

async function gitOut(dir: string, ...args: string[]): Promise<string> {
  const run = await git(dir, ...args);
  if (run.code !== 0) throw new Error(`git ${args.join(' ')} in ${dir} exited ${run.code}: ${run.err}`);
  return run.out;
}

const gone = (error: unknown) => {
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'ESRCH';
};

interface Running { paths: Map<string, Holder>; unreadable: Holder[] }

function ownProcesses(proc: string): Running {
  const uid = process.getuid?.();
  if (uid === undefined) throw new Error('the worktree sweep reads running processes from /proc, which this platform does not have');
  const running: Running = { paths: new Map(), unreadable: [] };
  for (const entry of readdirSync(proc)) {
    if (!/^\d+$/.test(entry)) continue;
    const dir = join(proc, entry);
    try {
      if (statSync(dir).uid !== uid) continue;
      const holder = { pid: Number(entry), name: readFileSync(join(dir, 'comm'), 'utf8').trim() };
      try {
        running.paths.set(readlinkSync(join(dir, 'cwd')), holder);
        for (const fd of readdirSync(join(dir, 'fd'))) running.paths.set(readlinkSync(join(dir, 'fd', fd)), holder);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EACCES') throw error;
        running.unreadable.push(holder);
      }
    } catch (error) {
      if (!gone(error)) throw error;
    }
  }
  return running;
}

function holderUnder(paths: Map<string, Holder>, folder: string): Holder | undefined {
  const roots = [...new Set([folder, realpathSync(folder)])];
  for (const [path, holder] of paths) {
    if (roots.some((root) => path === root || path.startsWith(`${root}/`))) return holder;
  }
  return undefined;
}

async function whyKept(repo: string, main: string, mainLine: Set<string>, tree: Linked): Promise<string | undefined> {
  if (tree.locked !== undefined) return tree.locked ? `it is locked: ${tree.locked}` : 'it is locked';
  const reachable = await git(repo, 'merge-base', '--is-ancestor', tree.head, main);
  if (reachable.code === 1) return `its HEAD is not on ${main}`;
  if (reachable.code !== 0) throw new Error(`git merge-base --is-ancestor ${tree.head} ${main} exited ${reachable.code}: ${reachable.err}`);
  if (mainLine.has(tree.head)) return `its HEAD is on ${main}'s own line, so it was branched from ${main} and nothing of it was merged yet`;
  const status = (await gitOut(tree.path, 'status', '--porcelain=v1')).split('\n').filter(Boolean);
  if (status.some((line) => !line.startsWith('??'))) return 'it has changes to tracked files';
  if (status.length > 0) return 'it has untracked files that are not ignored';
  const ignored = (await gitOut(tree.path, '-c', 'core.quotePath=false', 'status', '--porcelain=v1', '--ignored')).split('\n').filter((line) => line.startsWith('!! ')).map((line) => line.slice(3));
  const kept = ignored.filter((path) => !REBUILT.test(path));
  if (kept.length > 0) return `it holds ignored files nothing rebuilds: ${kept.join(', ')}`;
  return undefined;
}

export async function sweepWorktrees(repo: string, main: string, proc = '/proc'): Promise<Swept> {
  const trees = linkedWorktrees(await gitOut(repo, 'worktree', 'list', '--porcelain'));
  const mainLine = new Set((await gitOut(repo, 'rev-list', '--first-parent', main)).split('\n'));
  const swept: Swept = { removed: [], kept: [], branches: [], pruned: [], unreadable: [] };
  const candidates: Linked[] = [];
  for (const tree of trees) {
    if (tree.prunable) {
      swept.pruned.push(tree.path);
      continue;
    }
    const why = await whyKept(repo, main, mainLine, tree);
    if (why === undefined) candidates.push(tree);
    else swept.kept.push({ path: tree.path, why });
  }
  const running: Running = candidates.length > 0 ? ownProcesses(proc) : { paths: new Map(), unreadable: [] };
  swept.unreadable = running.unreadable.map((one) => `${one.pid} ${one.name}`);
  for (const tree of candidates) {
    const holder = holderUnder(running.paths, tree.path);
    if (holder) {
      swept.kept.push({ path: tree.path, why: `a running process is in it: ${holder.pid} ${holder.name}` });
      continue;
    }
    const removed = await git(repo, 'worktree', 'remove', tree.path);
    if (removed.code !== 0) {
      swept.kept.push({ path: tree.path, why: `git worktree remove refused: ${removed.err}` });
      continue;
    }
    swept.removed.push({ path: tree.path, ...(tree.branch === undefined ? {} : { branch: tree.branch }) });
  }
  await gitOut(repo, 'worktree', 'prune');
  for (const one of swept.removed) {
    if (one.branch === undefined) continue;
    const deleted = await git(repo, 'branch', '-d', one.branch);
    swept.branches.push(deleted.code === 0 ? { name: one.branch, deleted: true } : { name: one.branch, deleted: false, why: deleted.err.split('\n')[0] ?? '' });
  }
  return swept;
}

export interface Prune { what: string; args: string[] }

export const DOCKER_PRUNES: Prune[] = [
  { what: 'Docker\'s build cache', args: ['builder', 'prune', '-f'] },
];

export async function pruneDocker(prunes: readonly Prune[]): Promise<string[]> {
  const said: string[] = [];
  for (const prune of prunes) {
    try {
      const run = await here.run({ command: 'docker', args: prune.args });
      if (run.code !== 0) {
        said.push(`${prune.what}: docker ${prune.args.join(' ')} failed (exit ${run.code}): ${run.stderr.trim()}`);
        continue;
      }
      const total = /^Total(?: reclaimed space)?:\s*(\S+)/m.exec(run.stdout)?.[1];
      said.push(total === undefined ? `${prune.what}: docker ${prune.args.join(' ')} did not say what it reclaimed: ${run.stdout.trim()}` : `${prune.what}: reclaimed ${total}`);
    } catch (error) {
      said.push(`${prune.what}: docker ${prune.args.join(' ')} could not run: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return said;
}

export function roomOn(mounts: readonly string[]): Room[] {
  return mounts.map((mount) => {
    const stats = statfsSync(mount);
    return { mount, size: stats.blocks * stats.bsize, available: stats.bavail * stats.bsize };
  });
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  try {
    for (const line of sweepReport(await sweepWorktrees(process.cwd(), MAIN))) console.log(line);
  } catch (error) {
    console.error(`the worktree sweep failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
  for (const line of [...await pruneDocker(DOCKER_PRUNES), ...headroomReport(roomOn(WATCHED_MOUNTS))]) console.log(line);
}
