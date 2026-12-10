import { holdLock, type LockName } from '../timed-lock.js';

const [folder = '', command = '', name = 'timed-run'] = process.argv.slice(2);
holdLock({ name: name as LockName, folder, worktree: '/a/worktree', command, env: process.env, say: (line) => console.log(line) }).then(() => {
  console.log(`holding as ${process.pid}.`);
  process.stdin.resume();
  process.stdin.on('end', () => process.exit(0));
}, (err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
