import { existsSync } from 'node:fs';
import { appendFile, mkdir, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { writeWhole } from '@koala/engine-core/files';
import type { Step } from '@koala/provision';
import { describedBy, RecordRefused, stepOf, type Description, type RemovableWhenAbsent, type StepRecord, type WorldContext } from './registry.js';
import { alive, checkoutFolder, gone, readOr, runFolder, startedBy, type TestRun } from './run.js';

export const APPLIED = 'applied.json';
export const RECORD = '.run';
export const CHECKOUT_FILE = 'checkout';
const READABLE = 0o644;

export type AppliedState = 'applying' | 'applied';

export interface Recorded extends StepRecord {
  state: AppliedState;
}

export const sameRecord = (one: StepRecord, other: StepRecord): boolean => one.description === other.description && JSON.stringify(one.place) === JSON.stringify(other.place);

type Entry = Recorded | (StepRecord & { state: 'forgotten' });

export const appliedText = (records: readonly Recorded[]): string => records.map((record) => `${JSON.stringify(record)}\n`).join('');

const CUT_SHORT = 'was cut short, as by a power cut';
export const RECORD_CUT = `its record ${CUT_SHORT}`;
export const LIST_CUT = `its list of what it applied ${CUT_SHORT}, so only what it still names is known`;

function wholeJson<T>(text: string): T | undefined {
  try {
    return JSON.parse(text) as T;
  } catch (err) {
    if (err instanceof SyntaxError) return undefined;
    throw err;
  }
}

function heldAfter(entries: readonly Entry[]): Recorded[] {
  const held: Recorded[] = [];
  for (const entry of entries) {
    const at = held.findIndex((one) => sameRecord(one, entry));
    if (entry.state === 'forgotten') {
      if (at !== -1) held.splice(at, 1);
    } else if (at === -1) held.push(entry);
    else held[at] = entry;
  }
  return held;
}

const notWhole = (folder: string, line: number): Error =>
  new Error(`line ${line} of ${join(folder, APPLIED)} is not a whole record, so what that run applied cannot be told: remove what the file names, then ${folder}`);

async function appliedLines(folder: string): Promise<{ entries: Entry[]; empty: boolean; cutLine?: number }> {
  const text = await readOr(() => readFile(join(folder, APPLIED), 'utf8'), gone);
  const lines = (text ?? '').split('\n').filter(Boolean);
  const entries: Entry[] = [];
  for (const [at, line] of lines.entries()) {
    const entry = wholeJson<Entry>(line);
    if (entry !== undefined) entries.push(entry);
    else if (at === lines.length - 1) return { entries, empty: false, cutLine: at + 1 };
    else throw notWhole(folder, at + 1);
  }
  return { entries, empty: text === '' };
}

export async function appliedOf(folder: string): Promise<Recorded[]> {
  const { entries, cutLine } = await appliedLines(folder);
  if (cutLine !== undefined) throw notWhole(folder, cutLine);
  return heldAfter(entries);
}

export async function leftAppliedOf(folder: string): Promise<{ records: Recorded[]; cut: boolean }> {
  const { entries, empty, cutLine } = await appliedLines(folder);
  return { records: heldAfter(entries), cut: empty || cutLine !== undefined };
}

export async function mendApplied(folder: string): Promise<void> {
  const { records, cut } = await leftAppliedOf(folder);
  if (cut) await writeWhole(join(folder, APPLIED), appliedText(records), READABLE);
}

const noted = (folder: string, entry: Entry): Promise<void> =>
  appendFile(join(folder, APPLIED), `${JSON.stringify({ description: entry.description, module: entry.module, place: entry.place, state: entry.state })}\n`, { flush: true });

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

interface RunRecord { pid: number; started: string }

export type ReadRunRecord = { whole: RunRecord } | { cutShort: true };

export async function runRecordIn(folder: string): Promise<ReadRunRecord | undefined> {
  const text = await readOr(() => readFile(join(folder, RECORD), 'utf8'), gone);
  if (text === undefined) return undefined;
  const whole = wholeJson<RunRecord>(text);
  return whole === undefined ? { cutShort: true } : { whole };
}

export async function cutRunIsGone(folder: string, pid: number): Promise<void> {
  const written = await readOr(() => stat(join(folder, RECORD)), gone);
  if (written === undefined || !await startedBy(pid, written.mtimeMs)) return;
  throw new Error(`${folder} is the folder of test run ${pid}, and ${RECORD_CUT}, but process ${pid} was already going when it was written, so whether that run is gone cannot be told: once process ${pid} has ended, the next sweep removes the folder; if process ${pid} is no test run, remove ${folder}`);
}

export type RunIn = 'going' | 'gone' | 'gone, its record cut short';

export async function runIn(folder: string, pid: number): Promise<RunIn> {
  const record = await runRecordIn(folder);
  if (record && 'cutShort' in record) {
    await cutRunIsGone(folder, pid);
    return 'gone, its record cut short';
  }
  if (record) return await alive(record.whole.pid, record.whole.started) ? 'going' : 'gone';
  const made = await readOr(() => stat(folder), gone);
  return made !== undefined && await startedBy(pid, made.mtimeMs) ? 'going' : 'gone';
}

async function goneRunIn(folder: string, run: TestRun): Promise<string | undefined> {
  const record = await runRecordIn(folder);
  if (record && 'whole' in record) return record.whole.pid === run.pid && record.whole.started === run.started ? undefined : `gone test run ${record.whole.pid}`;
  if (!existsSync(folder)) return undefined;
  const state = await runIn(folder, run.pid);
  if (state === 'going') return undefined;
  return state === 'gone' ? 'a gone test run' : `gone test run ${run.pid} (${RECORD_CUT})`;
}

export function runFolderStep(run: TestRun, id = 'run-folder', recordsIn: string = runFolder(run)): Step<WorldContext> {
  const folder = runFolder(run);
  const leftBy = (whose: string): string => `${folder} holds what ${whose} left`;
  return {
    id,
    title: `This test run's folder, ${folder}`,
    async check() {
      const whose = await goneRunIn(folder, run);
      if (whose) return { done: false, why: leftBy(whose) };
      return existsSync(join(folder, RECORD)) ? { done: true } : { done: false, why: `${folder} is not made yet` };
    },
    async apply() {
      const whose = await goneRunIn(folder, run);
      if (whose) throw new Error(`${leftBy(whose)}: the sweep of what gone test runs left removes it before this run's folder is made`);
      await mkdir(folder, { recursive: true });
      await writeWhole(join(checkoutFolder(run.root, run.checkout), CHECKOUT_FILE), run.checkout, READABLE);
      await writeWhole(join(folder, RECORD), JSON.stringify({ pid: run.pid, started: run.started, ...(run.parent === undefined ? {} : { parent: run.parent }) }), READABLE);
    },
    async remove(_ctx, progress) {
      const held = await appliedOf(recordsIn);
      if (held.length > 0) throw new Error(`${folder} still holds what test run ${run.pid} applied${recordsIn === folder ? '' : ` (recorded in ${recordsIn})`}: ${(await Promise.all(held.map(async (record) => (await stepOf(record)).title))).join(', ')}; it is kept so the next run removes them`);
      await rm(folder, { recursive: true, force: true });
      progress.line(`removed ${folder}`);
    },
  };
}
