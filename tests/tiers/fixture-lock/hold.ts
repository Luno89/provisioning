import { holdTimedLock } from '../timed-lock.js';

const [folder = '', command = ''] = process.argv.slice(2);
holdTimedLock({ folder, worktree: '/a/worktree', command, env: process.env, say: (line) => console.log(line) }).then(() => {
  console.log(`holding as ${process.pid}.`);
  process.stdin.resume();
  process.stdin.on('end', () => process.exit(0));
}, (err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
