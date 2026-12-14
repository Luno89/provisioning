import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { thisRun } from '../tiers/run-stamp.js';
import { projectOfTest, type Setup } from '../tiers/projects.js';
import { gatherEnv, HASHED_PATHS, ROOT } from './artifacts.js';
import { fileHashes, filesToRerun, gatherChange, rerunWithScripts, type Change, type FilesToRerun } from './impact.js';
import { importersAmong, readIn as textIn, referencingIn } from '../lib/imports.js';
import { builtGraph } from './repo-graph.js';
import { STAGED } from './staged.js';
import { providedIn, setupsFor } from './setups.js';
import { workspaceOf, WORKSPACES, type Workspace } from './workspaces.js';

const TEST_FILE = /\.test\.(ts|tsx|mjs)$/;
const REPO_TESTS = /^tests\/(lib|coupling|alignment|tiers)\/[^/]+\.test\.ts$/;
const BACKEND = WORKSPACES.find((workspace) => workspace.name === 'backend')!;

export const run = (command: string, args: string[], cwd = ROOT, env: NodeJS.ProcessEnv = process.env): boolean =>
  spawnSync(command, args, { cwd, env, stdio: 'inherit' }).status === 0;

const readIn = (file: string): string | undefined => { try { return readFileSync(join(ROOT, file), 'utf8'); } catch { return undefined; } };

async function providersOf(workspace: Workspace): Promise<Map<string, string>> {
  const table = join(ROOT, workspace.folder, 'vitest.setups.ts');
  const providers = new Map<string, string>();
  if (!existsSync(table)) return providers;
  const { OPTIONAL_SETUPS } = await import(pathToFileURL(table).href) as { OPTIONAL_SETUPS: Record<string, Setup> };
  for (const [name, setup] of Object.entries(OPTIONAL_SETUPS)) {
    for (const key of providedIn(readFileSync(join(ROOT, workspace.folder, setup.globalSetup), 'utf8'))) providers.set(key, name);
  }
  return providers;
}

const workspaceOfTest = (test: string): Workspace | undefined => (REPO_TESTS.test(test) ? BACKEND : workspaceOf(test));

export const testFilesIn = (hashes: Readonly<Record<string, string>>): string[] =>
  Object.keys(hashes).filter((file) => TEST_FILE.test(file) && workspaceOfTest(file) !== undefined);

export function plannedRerun(change: Change, failed: readonly string[]): FilesToRerun {
  const tests = testFilesIn(fileHashes(ROOT, HASHED_PATHS));
  const gone = failed.filter((file) => !tests.includes(file));
  if (gone.length > 0) return { full: true, because: `${gone.join(', ')}, which failed where the gather last ran, is no tier test file now` };
  const shell = { referencing: referencingIn(ROOT), read: textIn(ROOT), importers: (helpers: readonly string[]) => importersAmong(ROOT, tests, helpers) };
  return filesToRerun(rerunWithScripts(builtGraph(ROOT, WORKSPACES, { withinFiles: true, fromTests: true }).graph, gatherChange(change), tests, shell), tests.length, failed);
}

export async function runKeepingProofs(tests: readonly string[], changed: ReadonlySet<string>): Promise<boolean> {
  let passed = true;
  for (const workspace of WORKSPACES) {
    const mine = tests.filter((test) => workspaceOfTest(test) === workspace);
    if (mine.length === 0) continue;
    const cwd = join(ROOT, workspace.folder);
    const integration = mine.filter((test) => projectOfTest(test) !== 'unit');
    const setups = setupsFor(integration, [], changed, { read: readIn, exists: (file) => existsSync(join(ROOT, file)), providers: await providersOf(workspace) });
    const projects = [...new Set(mine.map(projectOfTest))];
    if (integration.length > 0) console.log(`${workspace.name}: ${mine.length} test files, starting ${setups.length > 0 ? setups.join(', ') : 'none'} of its optional setups`);
    const ok = run('npx', ['vitest', 'run', ...projects.flatMap((project) => ['--project', project]), ...mine.map((test) => relative(cwd, join(ROOT, test)))], cwd, { ...gatherEnv(process.env, STAGED, await thisRun(process.env)), KOALA_SETUPS: setups.join(',') });
    passed &&= ok;
  }
  return passed;
}
