import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SHARED_VARIABLE } from '@koala/engine-core/testing/shared';
import { localCommands, removeSteps, roomStep, runSteps, terminalReporter, type Step } from '@koala/provision';
import { RUN_NEEDS, THIS_CHECKOUT } from '@koala/provision/testing';
import { appliedStep, DISK_TESTS, RUN_VARIABLE, runEnv, runFolder, runFolderStep, runOf, runOfEnv, TESTS_FOLDER, WORLD_VARIABLE, type RemovableWhenAbsent, type StepRecord, type TestRun, type WorldContext } from '../src/index.js';
import { planSaid, planWorld } from '../src/plan.js';
import { goneRunsOf, LEFTOVERS_ID, leftoversStep, strayActions, type LeftoversOptions } from './leftovers.js';
import { namedSetup, namingSteps } from './setup-step.js';

export type Say = (text: string) => void;

const sayOnStderr: Say = (text) => { process.stderr.write(`${text}\n`); };

async function planned(steps: readonly Step<WorldContext>[], ctx: WorldContext, say: Say, sweeping?: { run: TestRun; roots: readonly string[]; options: LeftoversOptions }): Promise<void> {
  const gone = sweeping ? await goneRunsOf(sweeping.run, sweeping.roots) : [];
  const actions = await planWorld(sweeping ? steps.filter((step) => step.id !== LEFTOVERS_ID) : steps, ctx, [], gone);
  if (sweeping) actions.unshift(...await strayActions(sweeping.run, sweeping.options, ctx));
  if (actions.length > 0) say(planSaid(actions));
}

const reporter = namingSteps(terminalReporter({ write: (text: string) => process.stderr.write(text) }));

const WORLDS_UP = Symbol.for('koala.worldsUp');

interface WorldUp { worlds: number; remove: () => Promise<void> }

const worldsUp = (): Map<string, WorldUp> => ((globalThis as unknown as Record<typeof WORLDS_UP, Map<string, WorldUp> | undefined>)[WORLDS_UP] ??= new Map<string, WorldUp>());

export interface WorldOptions extends LeftoversOptions {
  sweep?: boolean;
  world?: readonly StepRecord[];
  say?: Say;
  outer?: string;
  disk?: string;
  env?: NodeJS.ProcessEnv;
}

export async function startWorld(options: WorldOptions): Promise<() => Promise<void>> {
  const { sweep = true, world = [], say = sayOnStderr, outer: given, disk: diskRoot = DISK_TESTS, env = process.env, ...leftovers } = options;
  const outer = given ?? env[SHARED_VARIABLE] ?? tmpdir();
  const ownWorld = String(process.pid);
  const underAnotherWorld = env[WORLD_VARIABLE] !== undefined && env[WORLD_VARIABLE] !== ownWorld;
  const run = env[RUN_VARIABLE] && !underAnotherWorld ? runOfEnv(env, join(outer, TESTS_FOLDER)) : await runOf(process.pid, join(outer, TESTS_FOLDER), THIS_CHECKOUT);
  const ctx: WorldContext = { commands: localCommands(process.env) };
  await mkdir(diskRoot, { recursive: true });
  const disk = { ...run, root: diskRoot };
  const own = await Promise.all(world.map((record) => appliedStep(disk, record)));
  const key = runFolder(run);
  const up = worldsUp().get(key);
  const base: Step<WorldContext>[] = up ? [] : [
    runFolderStep(run, 'run-folder', runFolder(disk)),
    runFolderStep(disk, 'run-disk-folder'),
    ...(sweep ? [leftoversStep(run, { ...leftovers, alsoIn: [diskRoot] })] : []),
    await roomStep({ id: 'room', for: 'a test run', path: outer, needs: RUN_NEEDS }),
  ];
  const steps = [...base, ...own];
  await planned(steps, ctx, say, sweep && !up ? { run, roots: [run.root, diskRoot], options: { ...leftovers, alsoIn: [diskRoot] } } : undefined);
  await runSteps(steps, ctx, reporter);
  const shared = up ?? { worlds: 0, remove: () => removeSteps(base, ctx, reporter) };
  shared.worlds += 1;
  worldsUp().set(key, shared);
  const before = env.TMPDIR;
  const worldBefore = env[WORLD_VARIABLE];
  env.TMPDIR = runFolder(run);
  env[WORLD_VARIABLE] = ownWorld;
  env[SHARED_VARIABLE] ??= outer;
  Object.assign(env, runEnv(run));
  return async () => {
    if (before === undefined) delete env.TMPDIR;
    else env.TMPDIR = before;
    if (worldBefore === undefined) delete env[WORLD_VARIABLE];
    else env[WORLD_VARIABLE] = worldBefore;
    await removeSteps(own, ctx, reporter);
    shared.worlds -= 1;
    if (shared.worlds > 0) return;
    worldsUp().delete(key);
    await shared.remove();
  };
}

export interface WorldPiece {
  record: StepRecord;
  step?: RemovableWhenAbsent;
}

export async function applyWorld(pieces: readonly WorldPiece[], env: NodeJS.ProcessEnv = process.env, root: string = DISK_TESTS, say: Say = sayOnStderr): Promise<() => Promise<void>> {
  const run = runOfEnv(env, root);
  const ctx: WorldContext = { commands: localCommands(process.env) };
  const steps = await Promise.all(pieces.map((piece) => appliedStep(run, piece.record, piece.step)));
  try {
    await planned(steps, ctx, say);
    await runSteps(steps, ctx, reporter);
  } catch (err) {
    await removeSteps(steps, ctx, reporter);
    throw err;
  }
  return () => removeSteps(steps, ctx, reporter);
}

export default namedSetup('this run\'s world', (): Promise<() => Promise<void>> => {
  return startWorld({ containers: true });
});
