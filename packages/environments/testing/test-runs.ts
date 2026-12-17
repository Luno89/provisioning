import { spawn, type ChildProcess } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach } from 'vitest';
import { runSteps } from '@koala/provision';
import { memoryReporter } from '@koala/provision/testing';
import { runFolderStep } from '../src/applied.js';
import type { WorldContext } from '../src/registry.js';
import { RUN_VARIABLE, runEnv, runFolder, runOf, type TestRun } from '../src/run.js';
import { TEST_SWEEP_ROOT_VARIABLE } from './leftovers.js';

export interface RunningRun { run: TestRun; maker: ChildProcess; worker: ChildProcess }

export interface TestRuns {
  track(child: ChildProcess): ChildProcess;
  sleeper(env?: Record<string, string>, cwd?: string, argv0?: string): ChildProcess;
  runningIn(root: string, checkout: string): Promise<RunningRun>;
}

export const ended = (child: ChildProcess): Promise<void> => (child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise((done) => child.once('exit', () => done())));

export const stillRunning = (child: ChildProcess): boolean => child.exitCode === null && child.signalCode === null;

export async function makerGone(one: RunningRun): Promise<RunningRun> {
  one.maker.kill('SIGKILL');
  await ended(one.maker);
  return one;
}

export function testRuns(ctx: WorldContext): TestRuns {
  const children: ChildProcess[] = [];
  afterEach(() => {
    for (const child of children.splice(0)) if (stillRunning(child)) child.kill('SIGKILL');
  });
  const track = (child: ChildProcess): ChildProcess => {
    children.push(child);
    return child;
  };
  const sleeper = (env: Record<string, string> = {}, cwd?: string, argv0?: string): ChildProcess => {
    const { [RUN_VARIABLE]: _outer, [TEST_SWEEP_ROOT_VARIABLE]: _root, ...outside } = process.env;
    return track(spawn('sleep', ['infinity'], { env: { ...outside, ...env }, stdio: 'ignore', ...(cwd ? { cwd } : {}), ...(argv0 ? { argv0 } : {}) }));
  };
  return {
    track,
    sleeper,
    async runningIn(root, checkout) {
      const maker = sleeper();
      const run = await runOf(maker.pid!, root, checkout);
      await runSteps([runFolderStep(run)], ctx, memoryReporter());
      await writeFile(join(runFolder(run), 'mongo-data'), 'written by the run');
      return { run, maker, worker: sleeper({ ...runEnv(run), [TEST_SWEEP_ROOT_VARIABLE]: root }) };
    },
  };
}
