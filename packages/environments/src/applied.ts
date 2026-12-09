import { existsSync } from 'node:fs';
import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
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

type Entry = Recorded | (StepRecord & { state: 'forgotten' });

export const appliedText = (records: readonly Recorded[]): string => records.map((record) => `${JSON.stringify(record)}\n`).join('');

export async function appliedOf(folder: string): Promise<Recorded[]> {
  const text = await readOr(() => readFile(join(folder, APPLIED), 'utf8'), gone);
  const held: Recorded[] = [];
  for (const line of (text ?? '').split('\n').filter(Boolean)) {
    const entry = JSON.parse(line) as Entry;
    const at = held.findIndex((one) => sameRecord(one, entry));
    if (entry.state === 'forgotten') {
      if (at !== -1) held.splice(at, 1);
    } else if (at === -1) held.push(entry);
    else held[at] = entry;
  }
  return held;
}

const noted = (folder: string, entry: Entry): Promise<void> =>
  appendFile(join(folder, APPLIED), `${JSON.stringify({ description: entry.description, module: entry.module, place: entry.place, state: entry.state })}\n`);

const recordIn = (folder: string, record: StepRecord, state: AppliedState): Promise<void> => noted(folder, { ...record, state });

export const forgetIn = (folder: string, record: StepRecord): Promise<void> => noted(folder, { ...record, state: 'forgotten' });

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

export function runFolderStep(run: TestRun, id = 'run-folder', recordsIn: string = runFolder(run)): Step<WorldContext> {
  const folder = runFolder(run);
  return {
    id,
    title: `This test run's folder, ${folder}`,
    check: async () => (existsSync(join(folder, RECORD)) ? { done: true } : { done: false, why: `${folder} is not made yet` }),
    async apply() {
      await mkdir(folder, { recursive: true });
      await writeFile(join(checkoutFolder(run.root, run.checkout), CHECKOUT_FILE), run.checkout);
      await writeFile(join(folder, RECORD), JSON.stringify({ pid: run.pid, started: run.started, ...(run.parent === undefined ? {} : { parent: run.parent }) }));
    },
    async remove(_ctx, progress) {
      const held = await appliedOf(recordsIn);
      if (held.length > 0) throw new Error(`${folder} still holds what test run ${run.pid} applied${recordsIn === folder ? '' : ` (recorded in ${recordsIn})`}: ${(await Promise.all(held.map(async (record) => (await stepOf(record)).title))).join(', ')}; it is kept so the next run removes them`);
      await rm(folder, { recursive: true, force: true });
      progress.line(`removed ${folder}`);
    },
  };
}
