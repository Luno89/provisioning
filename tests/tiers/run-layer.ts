import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { SAID_AT_ONCE, slowIn } from '../lib/at-once.js';
import { limitAsked } from '../lib/stuck.js';
import { LAYER_BUDGET, LAYER_LIMIT_ASKED, layerOverBudget, slowerFirst, type Tier } from '../lib/timings.js';
import { budgetAsked, filesListed, layerRunArgs, noFilesIn, testedWorkspaces, workspacesWithFiles } from './layers.js';
import { startByHandHere } from './failed-first.js';
import { runLayerProcess } from './layer-process.js';
import { MACHINE_LEFTOVERS } from './sweep.js';
import { thisRun } from './run-stamp.js';
import { holdTimedLock, timedLockFolder } from './timed-lock.js';
import { tierEnv } from '../coupling/staged.js';

const CHECKOUT = resolve(import.meta.dirname, '..', '..');
const VITEST = join(CHECKOUT, 'node_modules', '.bin', 'vitest');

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
const limit = limitAsked(LAYER_LIMIT_ASKED, process.env[LAYER_LIMIT_ASKED]);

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

if (process.env[SAID_AT_ONCE] === undefined) {
  const place = mkdtempSync(join(tmpdir(), 'koala-layer-said-'));
  process.once('exit', () => { rmSync(place, { recursive: true, force: true }); });
  process.env[SAID_AT_ONCE] = join(place, 'said.jsonl');
}
const saySlowFirst = (): void => { for (const line of slowerFirst(slowIn(process.env[SAID_AT_ONCE]!))) console.log(line); };

async function runAll(): Promise<number> {
  await holdTimedLock({ folder: timedLockFolder(process.env), worktree: CHECKOUT, command: `run-layer ${args.join(' ')}`, env: process.env, say: (line) => console.log(line) });
  if (ROOT === CHECKOUT) startByHandHere(`the ${layer} layer`, [layer]);
  const parent = await thisRun(process.env);
  const ones = workspacesToRun();
  const started = Date.now();
  const ran: string[] = [];
  for (const workspace of ones) {
    const ended = await runLayerProcess({ layer, workspace: workspace.folder, limit, command: VITEST, args: layerRunArgs(layer), cwd: join(ROOT, workspace.folder), env: tierEnv(process.env), stdio: 'inherit', parent, leftovers: MACHINE_LEFTOVERS, ran });
    if ('stopped' in ended) {
      saySlowFirst();
      console.error(ended.stopped);
      process.exit(1);
    }
    if (ended.code !== 0) {
      saySlowFirst();
      console.error(`${workspace.name}: the ${layer} layer failed`);
      process.exit(ended.code ?? 1);
    }
    ran.push(workspace.name);
  }
  return (Date.now() - started) / 1000;
}

function judge(seconds: number): void {
  saySlowFirst();
  console.log(layerOverBudget(layer, seconds, budget) ?? `the ${layer} layer took ${Math.round(seconds)} s of its ${budget} s budget`);
}

runAll().then(judge, (err: unknown) => {
  console.error(err);
  process.exit(1);
});
