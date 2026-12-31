import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { STOP_AT_FIRST } from '../lib/at-once.js';
import { thisRun } from '../tiers/run-stamp.js';
import { projectOfTest, type Setup } from '../tiers/projects.js';
import { gatherEnv, HASHED_PATHS, ROOT } from './artifacts.js';
import type { Graph } from './graph.js';
import { fileHashes, filesToRerun, gatherChange, rerunWithReaders, type Change, type FilesToRerun, type ShellReaders } from './impact.js';
import { readersIn } from './plan-readers.js';
import { isTierFile } from '../lib/owed.js';
import { runsFrom } from '../lib/tdd-gate.js';
import { builtGraph } from './repo-graph.js';
import { STAGED } from './staged.js';
import { providersIn, setupsFor, startsIn, type SetupStarts, type SetupTables } from './setups.js';
import { changesCheckout, WHOLE_CHECKOUT, wholeCheckoutIn, type ReadsCheckout } from './whole-checkout.js';
import { workspaceOf, WORKSPACES, type Workspace } from './workspaces.js';

const TEST_FILE = /\.test\.(ts|tsx|mjs)$/;
const REPO_TESTS = /^tests\/(lib|lint|coupling|copies|alignment|tiers|root-steps)\/[^/]+\.test\.ts$/;

export const run = (command: string, args: string[], cwd = ROOT, env: NodeJS.ProcessEnv = process.env): boolean =>
  spawnSync(command, args, { cwd, env, stdio: 'inherit' }).status === 0;

export interface Checkout { root: string; workspaces: readonly Workspace[] }

const HERE: Checkout = { root: ROOT, workspaces: WORKSPACES };

const readerIn = (root: string) => (file: string): string | undefined => { try { return readFileSync(join(root, file), 'utf8'); } catch { return undefined; } };

async function tablesOf(workspace: Workspace, root: string): Promise<SetupTables> {
  const table = join(root, workspace.folder, 'vitest.setups.ts');
  return existsSync(table) ? await import(pathToFileURL(table).href) as Record<string, Record<string, Setup>> : {};
}

export async function setupStartsHere({ root, workspaces }: Checkout = HERE): Promise<SetupStarts> {
  const tables = new Map<string, SetupTables>();
  for (const workspace of workspaces) tables.set(workspace.folder, await tablesOf(workspace, root));
  return startsIn(tables, { read: readerIn(root), exists: (file) => existsSync(join(root, file)) });
}

export const testFilesIn = (hashes: Readonly<Record<string, string>>): string[] =>
  Object.keys(hashes).filter((file) => TEST_FILE.test(file) && (REPO_TESTS.test(file) || workspaceOf(file) !== undefined));

export interface Planning { graph: Graph; planned: string[]; tierFiles: string[]; shell: ShellReaders }

export function planningHere(): Planning {
  const hashes = fileHashes(ROOT, HASHED_PATHS);
  const planned = testFilesIn(hashes);
  return {
    graph: builtGraph(ROOT, WORKSPACES, { withinFiles: true, fromTests: true }).graph,
    planned,
    tierFiles: Object.keys(hashes).filter(isTierFile),
    shell: readersIn(ROOT, Object.keys(hashes), planned),
  };
}

export function rerunOver({ graph, planned, shell }: Planning, change: Change, failed: readonly string[], named: readonly ReadsCheckout[]): FilesToRerun {
  const wholeCheckout = wholeCheckoutIn(planned, named);
  const gone = failed.filter((file) => !planned.includes(file));
  if (gone.length > 0) return { full: true, because: `${gone.join(', ')}, which failed where the gather last ran, is no tier test file now` };
  const plan = filesToRerun(rerunWithReaders(graph, gatherChange(change), planned, shell), planned.length, failed);
  if (plan.full || !changesCheckout(change)) return plan;
  return { ...plan, files: [...new Set([...plan.files, ...wholeCheckout])].sort(), wholeCheckout };
}

export const plannedRerun = (change: Change, failed: readonly string[]): FilesToRerun => rerunOver(planningHere(), change, failed, WHOLE_CHECKOUT);

function byWorkspace(tests: readonly string[], workspaces: readonly Workspace[]): Map<Workspace, string[]> {
  const found = new Map<Workspace, string[]>(workspaces.map((workspace) => [workspace, []]));
  for (const test of tests) {
    const folder = runsFrom(test).workspace;
    const own = workspaces.find((workspace) => workspace.folder === folder);
    if (!own) throw new Error(`no workspace runs ${test}`);
    found.get(own)!.push(test);
  }
  return found;
}

export async function runKeepingProofs(tests: readonly string[], changed: ReadonlySet<string>, { root, workspaces }: Checkout = HERE): Promise<boolean> {
  let passed = true;
  for (const [workspace, mine] of byWorkspace(tests, workspaces)) {
    if (mine.length === 0) continue;
    const cwd = join(root, workspace.folder);
    const integration = mine.filter((test) => projectOfTest(test) !== 'unit');
    const setups = setupsFor(integration, [], changed, { read: readerIn(root), exists: (file) => existsSync(join(root, file)), providers: providersIn(await tablesOf(workspace, root), workspace.folder, readerIn(root)) });
    const projects = [...new Set(mine.map(projectOfTest))];
    if (integration.length > 0) console.log(`${workspace.name}: ${mine.length} test files, starting ${setups.length > 0 ? setups.join(', ') : 'none'} of its optional setups`);
    const ok = run('npx', ['vitest', 'run', ...projects.flatMap((project) => ['--project', project]), ...mine.map((test) => relative(cwd, join(root, test)))], cwd, { ...gatherEnv(process.env, STAGED, await thisRun(process.env)), KOALA_SETUPS: setups.join(',') });
    passed &&= ok;
    if (!ok && process.env[STOP_AT_FIRST]) break;
  }
  return passed;
}
