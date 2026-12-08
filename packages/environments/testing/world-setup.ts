import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SHARED_VARIABLE } from '@koala/engine-core/testing/shared';
import { localCommands, removeSteps, roomStep, runSteps, terminalReporter, type Step } from '@koala/provision';
import { RUN_NEEDS, THIS_CHECKOUT } from '@koala/provision/testing';
import { appliedStep, DISK_TESTS, runEnv, runFolder, runFolderStep, runOf, runOfEnv, TESTS_FOLDER, type RemovableWhenAbsent, type StepRecord, type WorldContext } from '../src/index.js';
import { leftoversStep, type LeftoversOptions } from './leftovers.js';

const reporter = terminalReporter({ write: (text: string) => process.stderr.write(text) });

export interface WorldOptions extends LeftoversOptions {
  sweep?: boolean;
  world?: readonly StepRecord[];
}

export async function startWorld(options: WorldOptions): Promise<() => Promise<void>> {
  const outer = tmpdir();
  const run = await runOf(process.pid, join(outer, TESTS_FOLDER), THIS_CHECKOUT);
  const ctx: WorldContext = { commands: localCommands(process.env) };
  await mkdir(DISK_TESTS, { recursive: true });
  const { sweep = true, world = [], ...leftovers } = options;
  const disk = { ...run, root: DISK_TESTS };
  const steps: Step<WorldContext>[] = [
    runFolderStep(run),
    runFolderStep(disk, 'run-disk-folder'),
    ...(sweep ? [leftoversStep(run, { ...leftovers, alsoIn: [DISK_TESTS] })] : []),
    await roomStep({ id: 'room', for: 'a test run', path: outer, needs: RUN_NEEDS }),
    ...await Promise.all(world.map((record) => appliedStep(disk, record))),
  ];
  await runSteps(steps, ctx, reporter);
  const before = process.env.TMPDIR;
  process.env.TMPDIR = runFolder(run);
  process.env[SHARED_VARIABLE] ??= outer;
  Object.assign(process.env, runEnv(run));
  return async () => {
    if (before === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = before;
    await removeSteps(steps, ctx, reporter);
  };
}

export interface WorldPiece {
  record: StepRecord;
  step?: RemovableWhenAbsent;
}

export async function applyWorld(pieces: readonly WorldPiece[], env: NodeJS.ProcessEnv = process.env, root: string = DISK_TESTS): Promise<() => Promise<void>> {
  const run = runOfEnv(env, root);
  const ctx: WorldContext = { commands: localCommands(process.env) };
  const steps = await Promise.all(pieces.map((piece) => appliedStep(run, piece.record, piece.step)));
  try {
    await runSteps(steps, ctx, reporter);
  } catch (err) {
    await removeSteps(steps, ctx, reporter);
    throw err;
  }
  return () => removeSteps(steps, ctx, reporter);
}

export default function setup(): Promise<() => Promise<void>> {
  return startWorld({ containers: true });
}
