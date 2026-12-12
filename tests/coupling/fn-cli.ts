import { functionReportOf } from '@koala/coupling';
import { HASHED_PATHS, ROOT } from './artifacts.js';
import { functionsNamed } from './fn.js';
import { fileHashes, testsReaching } from './impact.js';
import { judgeRepo } from './judging.js';
import { builtGraph } from './repo-graph.js';
import { runKeepingProofs, testFilesIn } from './rerun.js';
import { holdTimedLock, timedLockFolder } from '../tiers/timed-lock.js';
import { WORKSPACES } from './workspaces.js';

const USAGE = 'npm run coupling:fn -- <file>#<function> [more…] [--no-run]';
const args = process.argv.slice(2);
const noRun = args.includes('--no-run');
const unknown = args.filter((arg) => arg.startsWith('--') && arg !== '--no-run');
const asked = args.filter((arg) => !arg.startsWith('--'));
if (unknown.length > 0 || asked.length === 0) {
  console.log(unknown.length > 0 ? `${unknown.join(', ')}: not an option of ${USAGE}` : USAGE);
  process.exit(1);
}

const seconds = (since: number): string => `${((Date.now() - since) / 1000).toFixed(1)}s`;
const started = Date.now();
const graph = builtGraph(ROOT, WORKSPACES, { withinFiles: true, fromTests: true }).graph;
const named = functionsNamed(graph, asked);
for (const missing of named.missing) {
  console.log(`${missing.asked}: ${missing.why}`);
  if (missing.near.length > 0) console.log(`  nearest: ${missing.near.join(', ')}`);
}
if (named.missing.length > 0) process.exit(1);
const ids = named.found.flatMap((found) => found.units.map((unit) => unit.id));

let passed = true;
if (noRun) console.log('--no-run: judged from the proofs kept from earlier runs only');
else {
  const tests = testsReaching(graph, ids, testFilesIn(fileHashes(ROOT, HASHED_PATHS)));
  console.log(tests.length > 0 ? `references reach ${tests.length} test files, which run: ${tests.join(', ')}` : 'references reach no test file, so nothing runs');
  if (tests.length > 0) {
    await holdTimedLock({ folder: timedLockFolder(process.env), worktree: ROOT, command: 'coupling:fn', env: process.env, say: (line) => console.log(line) });
    const running = Date.now();
    passed = await runKeepingProofs(tests, new Set());
    console.log(`the tests ${passed ? 'passed' : 'FAILED'} in ${seconds(running)}`);
  }
}

const judging = Date.now();
const { judged, codebase } = judgeRepo(ROOT, () => ({ units: ids }), (line) => console.log(line));
console.log(`judged in ${seconds(judging)}, ${seconds(started)} in all\n`);
const judgedIds = new Set(judged.functions.map((unit) => unit.id));
let refused = false;
for (const found of named.found) {
  for (const unit of found.units) {
    if (!judgedIds.has(unit.id)) {
      console.log(`${unit.file}:${unit.line} ${unit.name}\n  not judged: the coupler judges only code with behaviour outside tests\n`);
      continue;
    }
    console.log(`${functionReportOf(judged, codebase.runs, unit.id)}\n`);
    refused ||= judged.blocking.some((blocked) => blocked.id === unit.id);
  }
}
if (refused || !passed) process.exitCode = 1;
