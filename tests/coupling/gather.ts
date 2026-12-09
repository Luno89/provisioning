import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { commitOf, FAILED_NAMES, gatherEnv, gatherSummary, gatherWorkspace, HASHED_PATHS, layerLine, layerScripts, OUT, record, ROOT, runsOf, sourceOf, type LayerRun, type Timing, type WorkspaceGather } from './artifacts.js';
import type { TestRun } from '@koala/environments';
import { fileHashes } from './impact.js';
import { watchQuiet } from '../lib/quiet-watch.js';
import { WORKSPACES, type Workspace } from './workspaces.js';
import { refuseWithoutRoom } from '../tiers/room.js';
import { thisRun } from '../tiers/run-stamp.js';
import { holdTimedLock, timedLockFolder } from '../tiers/timed-lock.js';

interface Options { only: Workspace[]; out: string; cost: boolean }

function optionsFrom(args: readonly string[]): Options {
  const value = (flag: string) => { const at = args.indexOf(flag); return at >= 0 ? args[at + 1] : undefined; };
  const names = value('--only')?.split(',');
  const only = names ? names.map((name) => WORKSPACES.find((workspace) => workspace.name === name) ?? (() => { throw new Error(`no workspace ${name}: ${WORKSPACES.map((workspace) => workspace.name).join(', ')}`); })()) : [...WORKSPACES];
  return { only, out: resolve(value('--out') ?? OUT), cost: args.includes('--cost') };
}

function suite(workspace: Workspace, script: string, log: string, coverage: string | undefined, run: TestRun): LayerRun {
  const failedNames = `${log}.failed`;
  rmSync(failedNames, { force: true });
  const started = Date.now();
  const output = openSync(log, 'w');
  const env = gatherEnv(process.env, coverage, run);
  const watch = watchQuiet({ progress: true });
  let ran;
  try {
    ran = spawnSync('npm', ['run', script], { cwd: join(ROOT, workspace.folder), env: { ...env, ...watch.env, [FAILED_NAMES]: failedNames }, stdio: ['ignore', output, output] });
  } finally {
    watch.stop();
  }
  return { seconds: Math.round((Date.now() - started) / 100) / 10, passed: ran.status === 0, failed: existsSync(failedNames) ? readFileSync(failedNames, 'utf8') : '' };
}

const scriptsOf = (workspace: Workspace): string[] =>
  layerScripts(workspace.name, (JSON.parse(readFileSync(join(ROOT, workspace.folder, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }).scripts?.test);

const options = optionsFrom(process.argv.slice(2));
refuseWithoutRoom(ROOT);
const layersOf = new Map(options.only.map((workspace) => [workspace, scriptsOf(workspace)]));
await holdTimedLock({ folder: timedLockFolder(process.env), worktree: ROOT, command: `gather ${process.argv.slice(2).join(' ')}`.trim(), env: process.env, say: (line) => console.log(line) });
const gatherRun = await thisRun(process.env);
const folder = join(options.out, 'in-process');
const runs = runsOf(options.out, 'in-process');
const source = sourceOf();
const files = fileHashes(ROOT, HASHED_PATHS);
const at = new Date().toISOString();
rmSync(folder, { recursive: true, force: true });
mkdirSync(runs, { recursive: true });

const timings: Record<string, Timing> = {};
const gathered: (WorkspaceGather & { workspace: string })[] = [];
for (const workspace of options.only) {
  const run = (script: string, covered: boolean): LayerRun => {
    const layer = script.slice('test:'.length);
    const ran = suite(workspace, script, join(folder, `${workspace.name}.${layer}${covered ? '' : '-plain'}.log`), covered ? runs : undefined, gatherRun);
    if (!process.stdout.isTTY) console.log(layerLine(workspace.name, `${layer}${covered ? '' : ' without coverage'}`, ran));
    return ran;
  };
  const one = gatherWorkspace(layersOf.get(workspace)!, run, options.cost);
  timings[workspace.name] = one.timing;
  gathered.push({ workspace: workspace.name, ...one });
}
console.log(gatherSummary(gathered));

if (sourceOf() !== source) throw new Error('the code changed while it was gathered, so what was gathered is not kept: gather again');
record(options.out, {
  artifact: 'in-process',
  source,
  commit: commitOf(),
  at,
  workspaces: options.only.map((workspace) => workspace.name),
  complete: options.only.length === WORKSPACES.length,
  timings,
  files,
});
if (Object.values(timings).some((timing) => !timing.passed)) process.exitCode = 1;
