import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { thisRun } from '../tiers/run-stamp.js';
import { projectOfTest, type Setup } from '../tiers/projects.js';
import { gatherEnv, HASHED_PATHS, ROOT } from './artifacts.js';
import { changeInCheckout, fileHashes, testsToRerun } from './impact.js';
import { builtGraph } from './repo-graph.js';
import { STAGED } from './staged.js';
import { providedIn, setupsFor } from './setups.js';
import { holdTimedLock, timedLockFolder } from '../tiers/timed-lock.js';
import { workspaceOf, WORKSPACES, type Workspace } from './workspaces.js';

const TEST_FILE = /\.test\.(ts|tsx|mjs)$/;
const REPO_TESTS = /^tests\/(lib|coupling|alignment|tiers)\/[^/]+\.test\.ts$/;
const BACKEND = WORKSPACES.find((workspace) => workspace.name === 'backend')!;

const run = (command: string, args: string[], cwd = ROOT, env: NodeJS.ProcessEnv = process.env): boolean =>
  spawnSync(command, args, { cwd, env, stdio: 'inherit' }).status === 0;
const audit = (): void => { process.exitCode = run('npx', ['tsx', 'tests/coupling/audit.ts', '--require', 'in-process']) ? 0 : 1; };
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

await holdTimedLock({ folder: timedLockFolder(process.env), worktree: ROOT, command: 'refresh', env: process.env, say: (line) => console.log(line) });

const now = fileHashes(ROOT, HASHED_PATHS);
const tests = Object.keys(now).filter((file) => TEST_FILE.test(file) && workspaceOfTest(file) !== undefined);
const change = changeInCheckout(ROOT);
const plan = testsToRerun(builtGraph(ROOT, WORKSPACES, { withinFiles: true, fromTests: true }).graph, change, tests);
if (plan.full) {
  console.log(`${plan.because} changed, which every test may read, so everything is gathered`);
  if (run('npx', ['tsx', 'tests/coupling/gather.ts'])) audit(); else process.exitCode = 1;
} else {
  const changed = new Set([...change.whole, ...Object.keys(change.lines), ...Object.keys(change.removedAfter)]);
  console.log(`${changed.size} files changed since the last shipped commit; references reach ${plan.tests.length} test files, which run again`);
  if (plan.unheld.length > 0) console.log(`${plan.unheld.length} test files the code graph does not hold, so references cannot say whether this change reaches them, and they are not run: ${plan.unheld.join(', ')}`);
  let passed = true;
  for (const workspace of WORKSPACES) {
    const mine = plan.tests.filter((test) => workspaceOfTest(test) === workspace);
    if (mine.length === 0) continue;
    const cwd = join(ROOT, workspace.folder);
    const integration = mine.filter((test) => projectOfTest(test) !== 'unit');
    const setups = setupsFor(integration, [], changed, { read: readIn, exists: (file) => existsSync(join(ROOT, file)), providers: await providersOf(workspace) });
    const projects = [...new Set(mine.map(projectOfTest))];
    if (integration.length > 0) console.log(`${workspace.name}: ${mine.length} test files, starting ${setups.length > 0 ? setups.join(', ') : 'none'} of its optional setups`);
    const ok = run('npx', ['vitest', 'run', ...projects.flatMap((project) => ['--project', project]), ...mine.map((test) => relative(cwd, join(ROOT, test)))], cwd, { ...gatherEnv(process.env, STAGED, await thisRun(process.env)), KOALA_SETUPS: setups.join(',') });
    passed &&= ok;
  }
  if (!passed) process.exitCode = 1;
  audit();
}
