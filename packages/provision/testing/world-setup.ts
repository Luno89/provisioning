import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SHARED_VARIABLE } from '@koala/engine-core/testing/shared';
import { THIS_CHECKOUT } from './containers.js';
import { localCommands } from '../src/local-commands.js';
import { roomStep } from '../src/room.js';
import { removeSteps, runSteps, type Step } from '../src/steps.js';
import { terminalReporter } from '../src/terminal-reporter.js';
import { RUN_NEEDS } from './footprint.js';
import { appliedStep, DISK_TESTS, leftoversStep, runEnv, runFolder, runFolderStep, runOf, runOfEnv, TESTS_FOLDER, type LeftoversOptions, type RemovableWhenAbsent, type StepRecord, type WorldContext } from './world.js';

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
    ...world.map((record) => appliedStep(disk, record)),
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
  const steps = pieces.map((piece) => appliedStep(run, piece.record, piece.step));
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
