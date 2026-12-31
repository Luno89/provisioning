import { ROOT } from './artifacts.js';
import { changeBetween, changeInCheckout, reachedSaid } from './impact.js';
import { plannedRerun, run, runKeepingProofs } from './rerun.js';
import { startByHandHere } from '../tiers/failed-first.js';
import { holdTimedLock, timedLockFolder } from '../tiers/timed-lock.js';

const judge = (): boolean => run('npx', ['tsx', 'tests/coupling/v2-cli.ts']);

const sinceAt = process.argv.indexOf('--since');
const since = sinceAt >= 0 ? process.argv[sinceAt + 1] : undefined;
if (sinceAt >= 0 && !since) throw new Error('--since names the commit the change is measured from');
const alsoAt = process.argv.indexOf('--also');
const also = alsoAt >= 0 ? (process.argv[alsoAt + 1] ?? '').split(',').filter(Boolean) : [];
if (alsoAt >= 0 && also.length === 0) throw new Error('--also names the test files that failed where the gather last ran, comma-separated');

await holdTimedLock({ folder: timedLockFolder(process.env), worktree: ROOT, command: 'refresh', env: process.env, say: (line) => console.log(line) });
startByHandHere('the refresh');

const change = since ? changeBetween(ROOT, since, 'HEAD') : changeInCheckout(ROOT);
const planned = plannedRerun(change, also);
if (planned.full) {
  console.log(`${planned.because}, so everything is gathered`);
  const gathered = run('npx', ['tsx', 'tests/coupling/gather.ts']);
  if (!gathered || (!since && !judge())) process.exitCode = 1;
} else {
  const changed = new Set([...change.whole, ...Object.keys(change.lines), ...Object.keys(change.removedAfter)]);
  console.log(`${changed.size} files changed since ${since ? since.slice(0, 12) : 'the last shipped commit'}; ${planned.files.length} of ${planned.of} test files run again: ${also.length > 0 ? `the ${also.length} that failed there, ` : ''}those its references reach, and those the code graph does not hold, which references cannot place`);
  for (const line of reachedSaid(planned)) console.log(line);
  const passed = await runKeepingProofs(planned.files, changed);
  const judged = since ? true : judge();
  if (!judged || !passed) process.exitCode = 1;
}
