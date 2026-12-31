import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gatherEnv, gatherSummary, gatherWorkspace, layerLine, layerScripts, OUT, ROOT, sourceOf, type LayerRun, type Timing, type WorkspaceGather } from './artifacts.js';
import { STAGED } from './staged.js';
import { gatherLayer } from './gather-layer.js';
import { WORKSPACES, type Workspace } from './workspaces.js';
import { SAID_AT_ONCE, saidBeside, slowUnder, STOP_AT_FIRST } from '../lib/at-once.js';
import { startByHandHere } from '../tiers/failed-first.js';
import { refuseWithoutRoom } from '../tiers/room.js';
import { thisRun } from '../tiers/run-stamp.js';
import { MACHINE_LEFTOVERS } from '../tiers/sweep.js';
import { holdTimedLock, timedLockFolder } from '../tiers/timed-lock.js';

interface Options { only: Workspace[]; out: string; cost: boolean }

function optionsFrom(args: readonly string[]): Options {
  const value = (flag: string) => { const at = args.indexOf(flag); return at >= 0 ? args[at + 1] : undefined; };
  const names = value('--only')?.split(',');
  const only = names ? names.map((name) => WORKSPACES.find((workspace) => workspace.name === name) ?? (() => { throw new Error(`no workspace ${name}: ${WORKSPACES.map((workspace) => workspace.name).join(', ')}`); })()) : [...WORKSPACES];
  return { only, out: resolve(value('--out') ?? OUT), cost: args.includes('--cost') };
}

const scriptsOf = (workspace: Workspace): string[] =>
  layerScripts(workspace.name, (JSON.parse(readFileSync(join(ROOT, workspace.folder, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }).scripts?.test);

const options = optionsFrom(process.argv.slice(2));
refuseWithoutRoom(ROOT);
const layersOf = new Map(options.only.map((workspace) => [workspace, scriptsOf(workspace)]));
await holdTimedLock({ folder: timedLockFolder(process.env), worktree: ROOT, command: `gather ${process.argv.slice(2).join(' ')}`.trim(), env: process.env, say: (line) => console.log(line) });
startByHandHere('the gather');
const stopAtFirst = Boolean(process.env[STOP_AT_FIRST]);
const gatherRun = await thisRun(process.env);
const folder = join(options.out, 'in-process');
const source = sourceOf();
rmSync(folder, { recursive: true, force: true });
mkdirSync(folder, { recursive: true });
process.env[SAID_AT_ONCE] ??= saidBeside(join(folder, 'gather.log'));

const timings: Record<string, Timing> = {};
const gathered: (WorkspaceGather & { workspace: string })[] = [];
for (const workspace of options.only) {
  const run = async (script: string, covered: boolean): Promise<LayerRun> => {
    const layer = script.slice('test:'.length);
    const ran = await gatherLayer({ folder: join(ROOT, workspace.folder), script, log: join(folder, `${workspace.name}.${layer}${covered ? '' : '-plain'}.log`), env: gatherEnv(process.env, covered ? STAGED : undefined, gatherRun), parent: gatherRun, leftovers: MACHINE_LEFTOVERS });
    if (!process.stdout.isTTY) console.log(layerLine(workspace.name, `${layer}${covered ? '' : ' without coverage'}`, ran));
    return ran;
  };
  const one = await gatherWorkspace(layersOf.get(workspace)!, run, options.cost, stopAtFirst);
  timings[workspace.name] = one.timing;
  gathered.push({ workspace: workspace.name, ...one });
  if (stopAtFirst && !one.timing.passed) {
    console.log(`the gather ends at its first failure, in ${workspace.name}; the layers after it did not run`);
    break;
  }
}
console.log(gatherSummary(gathered, slowUnder(folder)));

if (sourceOf() !== source) throw new Error('the code changed while it was gathered, so what was gathered is not kept: gather again');
if (Object.values(timings).some((timing) => !timing.passed)) process.exitCode = 1;
