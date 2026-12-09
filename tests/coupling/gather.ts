import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { commitOf, gatherEnv, gatherSummary, gatherWorkspace, HASHED_PATHS, layerLine, layerScripts, OUT, record, ROOT, runsOf, sourceOf, type LayerRun, type Timing, type WorkspaceGather } from './artifacts.js';
import { localCommands, runSteps, terminalReporter } from '@koala/provision';
import { DISK_TESTS } from '@koala/environments';
import { leftoversStep } from '@koala/environments/testing';
import { gatherLayer } from './gather-layer.js';
import { fileHashes } from './impact.js';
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
  const run = async (script: string, covered: boolean): Promise<LayerRun> => {
    const layer = script.slice('test:'.length);
    const ran = await gatherLayer({ folder: join(ROOT, workspace.folder), script, log: join(folder, `${workspace.name}.${layer}${covered ? '' : '-plain'}.log`), env: gatherEnv(process.env, covered ? runs : undefined, gatherRun) });
    if (!process.stdout.isTTY) console.log(layerLine(workspace.name, `${layer}${covered ? '' : ' without coverage'}`, ran));
    return ran;
  };
  const one = await gatherWorkspace(layersOf.get(workspace)!, run, options.cost);
  timings[workspace.name] = one.timing;
  gathered.push({ workspace: workspace.name, ...one });
}
console.log(gatherSummary(gathered));
await runSteps([leftoversStep(gatherRun, { containers: true, alsoIn: [DISK_TESTS] })], { commands: localCommands(process.env) }, terminalReporter({ write: (text: string) => process.stdout.write(text) }));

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
