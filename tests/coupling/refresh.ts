import { HASHED_PATHS, ROOT } from './artifacts.js';
import { changeInCheckout, fileHashes, testsToRerun } from './impact.js';
import { builtGraph } from './repo-graph.js';
import { run, runKeepingProofs, testFilesIn } from './rerun.js';
import { holdTimedLock, timedLockFolder } from '../tiers/timed-lock.js';
import { WORKSPACES } from './workspaces.js';

const judge = (): boolean => run('npx', ['tsx', 'tests/coupling/v2-cli.ts']);

await holdTimedLock({ folder: timedLockFolder(process.env), worktree: ROOT, command: 'refresh', env: process.env, say: (line) => console.log(line) });

const tests = testFilesIn(fileHashes(ROOT, HASHED_PATHS));
const change = changeInCheckout(ROOT);
const plan = testsToRerun(builtGraph(ROOT, WORKSPACES, { withinFiles: true, fromTests: true }).graph, change, tests);
if (plan.full) {
  console.log(`${plan.because} changed, which every test may read, so everything is gathered`);
  if (!run('npx', ['tsx', 'tests/coupling/gather.ts']) || !judge()) process.exitCode = 1;
} else {
  const changed = new Set([...change.whole, ...Object.keys(change.lines), ...Object.keys(change.removedAfter)]);
  console.log(`${changed.size} files changed since the last shipped commit; references reach ${plan.tests.length} test files, which run again`);
  if (plan.unheld.length > 0) console.log(`${plan.unheld.length} test files the code graph does not hold, so references cannot say whether this change reaches them, and they are not run: ${plan.unheld.join(', ')}`);
  const passed = await runKeepingProofs(plan.tests, changed);
  if (!judge() || !passed) process.exitCode = 1;
}
