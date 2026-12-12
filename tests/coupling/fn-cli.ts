import { HASHED_PATHS, ROOT } from './artifacts.js';
import { scan } from './fn.js';
import type { Graph } from './graph.js';
import { fileHashes } from './impact.js';
import { judgeRepo, judgingGraph } from './judging.js';
import { builtGraph } from './repo-graph.js';
import { runKeepingProofs, testFilesIn } from './rerun.js';
import { holdTimedLock, timedLockFolder } from '../tiers/timed-lock.js';
import { WORKSPACES } from './workspaces.js';

const seconds = (since: number): string => `${((Date.now() - since) / 1000).toFixed(1)}s`;
const say = (line: string): void => console.log(line);
const started = Date.now();
let judging: Graph | undefined;
const judgingOnce = (): Graph => (judging ??= judgingGraph(ROOT));

process.exitCode = await scan(process.argv.slice(2), {
  graph: (withTests) => (withTests ? builtGraph(ROOT, WORKSPACES, { withinFiles: true, fromTests: true }).graph : judgingOnce()),
  tests: () => testFilesIn(fileHashes(ROOT, HASHED_PATHS)),
  run: async (tests) => {
    await holdTimedLock({ folder: timedLockFolder(process.env), worktree: ROOT, command: 'coupling:fn', env: process.env, say });
    const running = Date.now();
    const passed = await runKeepingProofs(tests, new Set());
    say(`the tests ${passed ? 'passed' : 'FAILED'} in ${seconds(running)}`);
    return passed;
  },
  judge: (units) => {
    const at = Date.now();
    const judged = judgeRepo(ROOT, () => ({ units }), say, judgingOnce());
    say(`judged in ${seconds(at)}, ${seconds(started)} in all\n`);
    return judged;
  },
  say,
});
