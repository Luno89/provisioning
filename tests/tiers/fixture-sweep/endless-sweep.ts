import { spawn } from 'node:child_process';
import { localCommands, runSteps } from '@koala/provision';
import { memoryReporter } from '@koala/provision/testing';
import { recordApplied, registerDescription, runFolderStep, runOf } from '@koala/environments';
import { clockFrom } from '../../lib/clock-from.js';
import { RUNS_CHECKOUT } from '../own-run.js';
import { sweepUnderLimit } from '../sweep.js';

let removing = false;

registerDescription('test-endless-file', (place) => ({
  id: `test-endless-file-${place.name ?? ''}`,
  title: `the test file ${place.name ?? ''} whose removal never ends`,
  check: async () => ({ done: true }),
  async apply() { return undefined; },
  remove: () => {
    removing = true;
    return new Promise<void>(() => undefined);
  },
}));

async function sweepsForever(): Promise<void> {
  const [root = '', disk = ''] = process.argv.slice(2);
  const maker = spawn('sleep', ['infinity'], { stdio: 'ignore' });
  const gone = await runOf(maker.pid!, root, RUNS_CHECKOUT);
  await runSteps([runFolderStep(gone)], { commands: localCommands(process.env) }, memoryReporter());
  await recordApplied(gone, { description: 'test-endless-file', module: '@koala/environments/testing', place: { name: 'never-removed' } });
  await new Promise<void>((done) => { maker.once('exit', () => done()); maker.kill('SIGKILL'); });
  await sweepUnderLimit(await runOf(process.pid, root, RUNS_CHECKOUT), { containers: false, disk }, process.env, clockFrom(() => removing, 50));
  console.log('the sweep ended');
}

sweepsForever().catch((err: unknown) => {
  console.error(err);
  process.exit(2);
});
