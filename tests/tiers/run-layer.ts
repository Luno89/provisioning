import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { liveRuns } from '../lib/test-runs.js';
import { LAYER_BUDGET, layerOverBudget, layerStoppedLine, type Tier } from '../lib/timings.js';
import { budgetAsked, filesListed, noFilesIn, testedWorkspaces, workspacesWithFiles } from './layers.js';
import { runEnv } from '@koala/environments';
import { thisRun } from './run-stamp.js';
import { holdTimedLock, timedLockFolder } from './timed-lock.js';

const CHECKOUT = resolve(import.meta.dirname, '..', '..');
const VITEST = join(CHECKOUT, 'node_modules', '.bin', 'vitest');
const RUN_ARGS: Partial<Record<Tier, string[]>> = { integration: ['--maxWorkers=50%'] };

const args = process.argv.slice(2);
const option = (flag: string): string | undefined => {
  const at = args.indexOf(flag);
  return at >= 0 ? args[at + 1] : undefined;
};

const layer = args[0] as Tier;
if (!(layer in LAYER_BUDGET)) {
  console.error(`run-layer takes one of ${Object.keys(LAYER_BUDGET).join(', ')}, not ${layer}`);
  process.exit(1);
}
const ROOT = resolve(option('--root') ?? CHECKOUT);
const asked = budgetAsked(layer, option('--budget'));
if ('refused' in asked) {
  console.error(asked.refused);
  process.exit(1);
}
const budget = asked.seconds;

const globs = (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { workspaces: string[] }).workspaces;
const workspaces = testedWorkspaces(
  globs,
  (dir) => readdirSync(join(ROOT, dir), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name),
  (folder) => existsSync(join(ROOT, folder, 'vitest.config.ts')),
);

function workspacesToRun(): typeof workspaces {
  const listed = new Map(workspaces.map((workspace) => {
    const listing = spawnSync(VITEST, ['list', '--filesOnly', '--project', layer], { cwd: join(ROOT, workspace.folder), encoding: 'utf8' });
    if (listing.status !== 0) {
      console.error(`${workspace.name}: listing the ${layer} files failed\n${listing.stdout}${listing.stderr}`);
      process.exit(1);
    }
    return [workspace.name, filesListed(layer, listing.stdout)];
  }));
  const ones = workspacesWithFiles(workspaces, listed);
  if (ones.length === 0) {
    console.error(noFilesIn(layer));
    process.exit(1);
  }
  return ones;
}

let running: ChildProcess | undefined;

const stopGroup = (child: ChildProcess): void => {
  try {
    process.kill(-child.pid!, 'SIGKILL');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err;
  }
};

process.once('exit', () => { if (running) stopGroup(running); });
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.once(signal, () => process.exit(1));
}

const stillRunning = (pid: number): string[] =>
  liveRuns().filter((run) => run.pid === pid).flatMap((run) => Object.values(run.files).map((file) => `${file.file}: ${file.doing}`));

type Ended = { code: number | null } | { stopped: string[] };

const ran = (folder: string, left: number): Promise<Ended> => new Promise((done, failed) => {
  const child = spawn(VITEST, ['run', '--project', layer, ...(RUN_ARGS[layer] ?? [])], { cwd: join(ROOT, folder), stdio: 'inherit', detached: true });
  running = child;
  let stopped: string[] | undefined;
  const limit = setTimeout(() => {
    stopped = stillRunning(child.pid!);
    stopGroup(child);
  }, Math.max(left, 0));
  child.once('error', (err) => { clearTimeout(limit); failed(err); });
  child.once('exit', (code) => {
    clearTimeout(limit);
    running = undefined;
    done(stopped ? { stopped } : { code });
  });
});

async function runAll(): Promise<number> {
  await holdTimedLock({ folder: timedLockFolder(process.env), worktree: CHECKOUT, command: `run-layer ${args.join(' ')}`, env: process.env, say: (line) => console.log(line) });
  Object.assign(process.env, runEnv(await thisRun(process.env)));
  const ones = workspacesToRun();
  const started = Date.now();
  for (const workspace of ones) {
    const ended = await ran(workspace.folder, budget * 1000 - (Date.now() - started));
    if ('stopped' in ended) {
      console.error(layerStoppedLine(layer, budget, ended.stopped));
      process.exit(1);
    }
    if (ended.code !== 0) {
      console.error(`${workspace.name}: the ${layer} layer failed`);
      process.exit(ended.code ?? 1);
    }
  }
  return (Date.now() - started) / 1000;
}

function judge(seconds: number): void {
  const over = layerOverBudget(layer, seconds);
  if (over) {
    console.error(over);
    process.exit(1);
  }
  console.log(`the ${layer} layer took ${Math.round(seconds)} s of the ${budget} s it may take`);
}

runAll().then(judge, (err: unknown) => {
  console.error(err);
  process.exit(1);
});
