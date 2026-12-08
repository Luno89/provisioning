import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, readlink, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { CommandRunner } from '../src/commands.js';
import { removeSteps, type Progress, type Reporter, type Step } from '../src/steps.js';
import { waiting, waitUntil, type WaitOptions } from '../src/wait-until.js';
import { containersOn } from './containers.js';

export const RUN_VARIABLE = 'KOALA_TEST_RUN';
export const TESTS_FOLDER = 'koala-tests';
export const DISK_TESTS = join(homedir(), '.cache', TESTS_FOLDER);
const RECORD = '.run';
const CHECKOUT_FILE = 'checkout';
const APPLIED = 'applied.json';
const DELETED = ' (deleted)';

export interface TestRun {
  root: string;
  checkout: string;
  pid: number;
  started: string;
}

export interface WorldContext {
  commands: CommandRunner;
  wait?: WaitOptions;
}

export interface StepRecord {
  description: string;
  place: Record<string, string>;
}

export type AppliedState = 'applying' | 'applied';

export interface Recorded extends StepRecord {
  state: AppliedState;
}

export type RemovableWhenAbsent = Step<WorldContext> & Required<Pick<Step<WorldContext>, 'remove'>>;

export type Description = (place: Record<string, string>) => RemovableWhenAbsent;

const descriptions = new Map<string, Description>();

export function registerDescription(id: string, describe: Description): void {
  if (descriptions.get(id) === describe) return;
  if (descriptions.has(id)) throw new Error(`a description ${id} is registered already; each description is registered once`);
  descriptions.set(id, describe);
}

export function stepOf(record: StepRecord): RemovableWhenAbsent {
  const describe = descriptions.get(record.description);
  if (!describe) throw new Error(`no description ${record.description} is registered, so what a test run applied with it (${JSON.stringify(record.place)}) cannot be removed`);
  return describe(record.place);
}

interface Leftover {
  said: string;
  remove(progress: Progress): Promise<void>;
}

const checkoutKey = (checkout: string): string => createHash('sha256').update(checkout).digest('hex').slice(0, 12);
const checkoutFolder = (root: string, checkout: string): string => join(root, checkoutKey(checkout));
export const runFolder = (run: TestRun): string => join(checkoutFolder(run.root, run.checkout), String(run.pid));
export const runEnv = (run: TestRun): Record<string, string> => ({ [RUN_VARIABLE]: `${run.pid}:${run.started}:${run.checkout}` });

const gone = (err: unknown): boolean => ['ENOENT', 'ESRCH'].includes((err as NodeJS.ErrnoException).code ?? '');
const notOurs = (err: unknown): boolean => gone(err) || (err as NodeJS.ErrnoException).code === 'EACCES';

async function readOr<T>(read: () => Promise<T>, unreadable: (err: unknown) => boolean): Promise<T | undefined> {
  try {
    return await read();
  } catch (err) {
    if (unreadable(err)) return undefined;
    throw err;
  }
}

interface Stat { state: string; parent: number; started: string }

async function statOf(pid: number): Promise<Stat | undefined> {
  const text = await readOr(() => readFile(`/proc/${pid}/stat`, 'utf8'), gone);
  if (text === undefined) return undefined;
  const fields = text.slice(text.lastIndexOf(')') + 2).split(' ');
  return { state: fields[0] ?? '', parent: Number(fields[1]), started: fields[19] ?? '' };
}

export async function alive(pid: number, started?: string): Promise<boolean> {
  const stat = await statOf(pid);
  if (!stat || stat.state === 'Z') return false;
  return started === undefined || stat.started === started;
}

export async function runOf(pid: number, root: string, checkout: string): Promise<TestRun> {
  const stat = await statOf(pid);
  if (!stat) throw new Error(`process ${pid} is not running, so it cannot own a test run`);
  return { root, checkout, pid, started: stat.started };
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
  const kept = { description: record.description, place: record.place, state };
  const at = records.findIndex((one) => sameRecord(one, record));
  await writeApplied(folder, at === -1 ? [...records, kept] : records.map((one, index) => (index === at ? kept : one)));
}

async function forgetIn(folder: string, record: StepRecord): Promise<void> {
  await writeApplied(folder, (await appliedOf(folder)).filter((one) => !sameRecord(one, record)));
}

export const recordApplying = (run: TestRun, record: StepRecord): Promise<void> => recordIn(runFolder(run), record, 'applying');
export const recordApplied = (run: TestRun, record: StepRecord): Promise<void> => recordIn(runFolder(run), record, 'applied');

export function appliedStep(run: TestRun, record: StepRecord, held?: RemovableWhenAbsent): Step<WorldContext> {
  const described = stepOf(record);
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
      if (held.length > 0) throw new Error(`${folder} still holds what test run ${run.pid} applied: ${held.map((record) => stepOf(record).title).join(', ')}; it is kept so the next run removes them`);
      await rm(folder, { recursive: true, force: true });
      progress.line(`removed ${folder}`);
    },
  };
}

async function runOfFolder(folder: string, name: string): Promise<{ pid: number; started?: string } | undefined> {
  if (!/^\d+$/.test(name)) return undefined;
  const record = await readOr(() => readFile(join(folder, name, RECORD), 'utf8'), gone);
  return record === undefined ? { pid: Number(name) } : JSON.parse(record) as { pid: number; started: string };
}

const forwarding = (progress: Progress): Reporter => ({
  started: () => undefined,
  alreadyDone: () => undefined,
  line: (_step, text) => progress.line(text),
  done: () => undefined,
  failed: () => undefined,
});

function leftStep(path: string, whose: string, record: Recorded): RemovableWhenAbsent {
  const describe = descriptions.get(record.description);
  if (!describe) throw new Error(`${whose} left ${record.description} (${JSON.stringify(record.place)}) in ${join(path, APPLIED)}, and no description ${record.description} is registered here: run from a checkout that registers ${record.description}, or remove ${path}`);
  const step = describe(record.place);
  return {
    ...step,
    async remove(ctx, progress) {
      try {
        await step.remove(ctx, progress);
      } catch (err) {
        if (record.state === 'applied') throw err;
        throw new Error(`${whose} was killed while applying ${step.title}, and its remove failed: ${err instanceof Error ? err.message : String(err)}; a description's remove must succeed when what it makes is absent or half made`, { cause: err });
      }
      await forgetIn(path, record);
    },
  };
}

async function leftApplied(path: string, whose: string, ctx: WorldContext): Promise<Leftover[]> {
  const steps = (await appliedOf(path)).map((record) => leftStep(path, whose, record));
  if (steps.length === 0) return [];
  return [{
    said: `removed what ${whose} applied, the last first: ${[...steps].reverse().map((step) => step.title).join(', ')}`,
    remove: (progress) => removeSteps(steps, ctx, forwarding(progress)),
  }];
}

async function goneRunFolders(folder: string, whose: (pid: number) => string, ctx: WorldContext): Promise<Leftover[]> {
  const names = await readOr(() => readdir(folder), gone) ?? [];
  const found: Leftover[] = [];
  for (const name of names) {
    const owner = await runOfFolder(folder, name);
    if (!owner || await alive(owner.pid, owner.started)) continue;
    const path = join(folder, name);
    found.push(...await leftApplied(path, whose(owner.pid), ctx));
    found.push({ said: `removed the folder of ${whose(owner.pid)}: ${path}`, remove: async () => { await rm(path, { recursive: true, force: true }); } });
  }
  return found;
}

async function leftFolders(run: TestRun, root: string, ctx: WorldContext): Promise<Leftover[]> {
  const found = await goneRunFolders(checkoutFolder(root, run.checkout), (pid) => `gone test run ${pid}`, ctx);
  const own = checkoutKey(run.checkout);
  for (const key of await readOr(() => readdir(root), gone) ?? []) {
    if (key === own) continue;
    const folder = join(root, key);
    const checkout = await readOr(() => readFile(join(folder, CHECKOUT_FILE), 'utf8'), gone);
    if (checkout === undefined || existsSync(checkout)) continue;
    found.push(...await goneRunFolders(folder, (pid) => `test run ${pid} of ${checkout}, a checkout that is gone`, ctx));
  }
  return found;
}

async function ancestors(): Promise<Set<number>> {
  const found = new Set<number>();
  for (let pid = process.pid; pid > 1 && !found.has(pid);) {
    found.add(pid);
    pid = (await statOf(pid))?.parent ?? 1;
  }
  return found;
}

function ranBy(environ: string): { pid: number; started: string; checkout: string } | undefined {
  const entry = environ.split('\0').find((one) => one.startsWith(`${RUN_VARIABLE}=`));
  if (!entry) return undefined;
  const [pid = '', started = '', ...checkout] = entry.slice(RUN_VARIABLE.length + 1).split(':');
  return { pid: Number(pid), started, checkout: checkout.join(':') };
}

const INSIDE_A_RUN = `start it through npm run test:<suite> or a tier, which sets ${RUN_VARIABLE}`;

export function runStamp(env: NodeJS.ProcessEnv): string {
  const value = env[RUN_VARIABLE];
  if (!value) throw new Error(`a run's stamp is known only inside a test run: ${INSIDE_A_RUN}`);
  return `k${createHash('sha256').update(value).digest('hex').slice(0, 8)}`;
}

export function runOfEnv(env: NodeJS.ProcessEnv, root: string): TestRun {
  const maker = ranBy(`${RUN_VARIABLE}=${env[RUN_VARIABLE] ?? ''}`);
  if (!env[RUN_VARIABLE] || !maker || !maker.pid) throw new Error(`a world piece is applied only inside a test run, so a killed run's is found and removed: ${INSIDE_A_RUN}`);
  return { root, checkout: maker.checkout, pid: maker.pid, started: maker.started };
}

export function vmFolderOf(env: NodeJS.ProcessEnv, disk: string): string {
  const maker = ranBy(`${RUN_VARIABLE}=${env[RUN_VARIABLE] ?? ''}`);
  if (!env[RUN_VARIABLE] || !maker || !maker.pid) throw new Error(`a VM is made only inside a test run, so what it leaves is found once the run is gone: ${INSIDE_A_RUN}`);
  return join(runFolder({ root: disk, checkout: maker.checkout, pid: maker.pid, started: maker.started }), 'vms');
}

async function why(run: TestRun, pid: number): Promise<string | undefined> {
  const environ = await readOr(() => readFile(`/proc/${pid}/environ`, 'utf8'), notOurs);
  if (environ === undefined) return undefined;
  const maker = ranBy(environ);
  if (maker) {
    if (maker.checkout === run.checkout && !(await alive(maker.pid, maker.started))) return `left by gone test run ${maker.pid}`;
    if (!existsSync(maker.checkout)) return `left by test run ${maker.pid} of ${maker.checkout}, a checkout that is gone`;
    return undefined;
  }
  const cwd = await readOr(() => readlink(`/proc/${pid}/cwd`), notOurs);
  const cmdline = await readOr(() => readFile(`/proc/${pid}/cmdline`, 'utf8'), notOurs);
  if (cwd?.endsWith(DELETED) && cmdline?.includes('vitest')) return `whose worktree ${cwd.slice(0, -DELETED.length)} is gone`;
  return undefined;
}

async function leftProcesses(run: TestRun): Promise<Leftover[]> {
  const spared = await ancestors();
  const found: Leftover[] = [];
  for (const name of await readdir('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    const pid = Number(name);
    if (spared.has(pid) || pid === run.pid) continue;
    const reason = await why(run, pid);
    if (!reason) continue;
    const stat = await statOf(pid);
    const cmdline = (await readOr(() => readFile(`/proc/${pid}/cmdline`, 'utf8'), notOurs) ?? '').split('\0').filter(Boolean).join(' ');
    if (!stat) continue;
    found.push({
      said: `stopped process ${pid} (${cmdline}), ${reason}`,
      async remove() {
        try {
          process.kill(pid, 'SIGKILL');
        } catch (err) {
          if (!gone(err)) throw err;
        }
        await waitUntil(`process ${pid} to end`, async () => ((await alive(pid, stat.started)) ? waiting(`process ${pid} is still running`) : true));
      },
    });
  }
  return found;
}

async function leftContainers(run: TestRun, commands: CommandRunner): Promise<Leftover[]> {
  const containers = containersOn(commands);
  return [
    ...(await containers.throwawayOrphans(run.checkout)).map((name) => ({ said: `removed throwaway container ${name}, whose test run is gone`, remove: () => containers.remove(name) })),
    ...(await containers.throwawayOrphanNetworks(run.checkout)).map((name) => ({ said: `removed throwaway network ${name}, whose test run is gone`, remove: () => containers.removeNetwork(name) })),
  ];
}

export interface LeftoversOptions {
  containers?: boolean;
  alsoIn?: readonly string[];
}

async function leftovers(run: TestRun, options: LeftoversOptions, ctx: WorldContext): Promise<Leftover[]> {
  const folders: Leftover[] = [];
  for (const root of [run.root, ...(options.alsoIn ?? [])]) folders.push(...await leftFolders(run, root, ctx));
  return [...await leftProcesses(run), ...folders, ...(options.containers ? await leftContainers(run, ctx.commands) : [])];
}

export function leftoversStep(run: TestRun, options: LeftoversOptions = {}): Step<WorldContext> {
  return {
    id: 'leftovers',
    title: `What this checkout's gone test runs left${options.containers ? ', containers included' : ''}`,
    async check(ctx) {
      const found = await leftovers(run, options, ctx);
      return found.length === 0 ? { done: true } : { done: false, why: `gone test runs left ${found.map((one) => one.said.replace(/^(removed|stopped) /, '')).join('; ')}` };
    },
    async apply(ctx, progress) {
      for (const leftover of await leftovers(run, options, ctx)) {
        await leftover.remove(progress);
        progress.line(leftover.said);
      }
    },
  };
}
