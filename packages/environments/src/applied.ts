import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Step } from '@koala/provision';
import { describedBy, RecordRefused, stepOf, type Description, type RemovableWhenAbsent, type StepRecord, type WorldContext } from './registry.js';
import { checkoutFolder, gone, readOr, runFolder, type TestRun } from './run.js';

export const APPLIED = 'applied.json';
export const RECORD = '.run';
export const CHECKOUT_FILE = 'checkout';

export type AppliedState = 'applying' | 'applied';

export interface Recorded extends StepRecord {
  state: AppliedState;
}

export const sameRecord = (one: StepRecord, other: StepRecord): boolean => one.description === other.description && JSON.stringify(one.place) === JSON.stringify(other.place);

export async function appliedOf(folder: string): Promise<Recorded[]> {
  const text = await readOr(() => readFile(join(folder, APPLIED), 'utf8'), gone);
  return text === undefined ? [] : JSON.parse(text) as Recorded[];
}

async function writeApplied(folder: string, records: readonly Recorded[]): Promise<void> {
  const path = join(folder, APPLIED);
  await writeFile(`${path}.next`, JSON.stringify(records));
  await rename(`${path}.next`, path);
}

async function recordIn(folder: string, record: StepRecord, state: AppliedState): Promise<void> {
  const records = await appliedOf(folder);
  const kept = { description: record.description, module: record.module, place: record.place, state };
  const at = records.findIndex((one) => sameRecord(one, record));
  await writeApplied(folder, at === -1 ? [...records, kept] : records.map((one, index) => (index === at ? kept : one)));
}

export async function forgetIn(folder: string, record: StepRecord): Promise<void> {
  await writeApplied(folder, (await appliedOf(folder)).filter((one) => !sameRecord(one, record)));
}

export const recordApplying = (run: TestRun, record: StepRecord): Promise<void> => recordIn(runFolder(run), record, 'applying');
export const recordApplied = (run: TestRun, record: StepRecord): Promise<void> => recordIn(runFolder(run), record, 'applied');

export async function leftStepOf(path: string, whose: string, record: StepRecord): Promise<RemovableWhenAbsent> {
  let describe: Description | undefined;
  try {
    describe = await describedBy(record);
  } catch (err) {
    if (!(err instanceof RecordRefused)) throw err;
    throw new Error(`${whose} left ${record.description} (${JSON.stringify(record.place)}) in ${join(path, APPLIED)}, ${err.message}: ${err.remedy} ${path}`, { cause: err });
  }
  if (!describe) throw new Error(`${whose} left ${record.description} (${JSON.stringify(record.place)}) in ${join(path, APPLIED)}, and no description ${record.description} is registered here: run from a checkout that registers ${record.description}, or remove ${path}`);
  return describe(record.place);
}

export async function appliedStep(run: TestRun, record: StepRecord, held?: RemovableWhenAbsent): Promise<Step<WorldContext>> {
  const described = await stepOf(record);
  if (held && held.id !== described.id) throw new Error(`the step held for ${record.description} is ${held.id}, not ${described.id}, the one its record describes`);
  const step = held ?? described;
  return {
    ...step,
    async apply(ctx, progress) {
      await recordApplying(run, record);
      await step.apply(ctx, progress);
      await recordApplied(run, record);
    },
    async remove(ctx, progress) {
      await step.remove(ctx, progress);
      await forgetIn(runFolder(run), record);
    },
  };
}

export function runFolderStep(run: TestRun, id = 'run-folder'): Step<WorldContext> {
  const folder = runFolder(run);
  return {
    id,
    title: `This test run's folder, ${folder}`,
    check: async () => (existsSync(join(folder, RECORD)) ? { done: true } : { done: false, why: `${folder} is not made yet` }),
    async apply() {
      await mkdir(folder, { recursive: true });
      await writeFile(join(checkoutFolder(run.root, run.checkout), CHECKOUT_FILE), run.checkout);
      await writeFile(join(folder, RECORD), JSON.stringify({ pid: run.pid, started: run.started }));
    },
    async remove(_ctx, progress) {
      const held = await appliedOf(folder);
      if (held.length > 0) throw new Error(`${folder} still holds what test run ${run.pid} applied: ${(await Promise.all(held.map(async (record) => (await stepOf(record)).title))).join(', ')}; it is kept so the next run removes them`);
      await rm(folder, { recursive: true, force: true });
      progress.line(`removed ${folder}`);
    },
  };
}
