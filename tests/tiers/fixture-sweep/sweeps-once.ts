import { runOf } from '@koala/environments';
import { RUNS_CHECKOUT } from '../own-run.js';
import { sweepUnderLimit } from '../sweep.js';

async function sweepsOnce(): Promise<void> {
  const [root = '', disk = ''] = process.argv.slice(2);
  await sweepUnderLimit(await runOf(process.pid, root, RUNS_CHECKOUT), { containers: false, disk });
  console.log('the sweep ended');
}

sweepsOnce().catch((err: unknown) => {
  console.error(err);
  process.exit(2);
});
