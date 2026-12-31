import { TEST_RUN } from '@koala/engine-core/child-env';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const RUN_VARIABLE = TEST_RUN;
export const WORLD_VARIABLE = 'KOALA_TEST_WORLD';
export const RUN_PARENT_VARIABLE = 'KOALA_TEST_RUN_PARENT';
export const TEST_SWEEP_ROOT_VARIABLE = 'KOALA_TEST_SWEEP_ROOT';
export const TESTS_FOLDER ='koala-tests';
export const DISK_TESTS = join(homedir(), '.cache', TESTS_FOLDER);

export interface TestRun {
  root: string;
  checkout: string;
  pid: number;
  started: string;
  parent?: string;
}

export const checkoutKey = (checkout: string): string => createHash('sha256').update(checkout).digest('hex').slice(0, 12);

export const isCheckoutKey = (name: string): boolean => /^[0-9a-f]{12}$/.test(name);
export const checkoutFolder = (root: string, checkout: string): string => join(root, checkoutKey(checkout));
export const runFolder = (run: TestRun): string => join(checkoutFolder(run.root, run.checkout), String(run.pid));
export const pidOfRunFolder = (name: string): number | undefined => (/^\d+$/.test(name) ? Number(name) : undefined);
export interface MadeIn { own: string; checkout: string | undefined; there: boolean; nameCut?: boolean }

export function whoseGoneRun(pid: number, made: MadeIn): string {
  if (made.nameCut) return `gone test run ${pid} of a checkout whose name was cut short, as by a power cut`;
  if (made.checkout === undefined) return `gone test run ${pid} of a checkout its folder does not name`;
  if (made.checkout === made.own) return `gone test run ${pid}`;
  return made.there ? `gone test run ${pid} of ${made.checkout}` : `test run ${pid} of ${made.checkout}, a checkout that is gone`;
}

export interface FoundMadeIn { own: string; checkout: string; there: boolean; kept: boolean }

export const sweeps = (made: FoundMadeIn): boolean => made.checkout === made.own || !made.there || made.kept;

const runValue = (run: TestRun): string => `${run.pid}:${run.started}:${run.checkout}`;

export const runEnv = (run: TestRun): Record<string, string> => ({ [RUN_VARIABLE]: runValue(run), ...(run.parent === undefined ? {} : { [RUN_PARENT_VARIABLE]: run.parent }) });

export const childScopeEnv = (parent: TestRun): Record<string, string | undefined> => ({ [RUN_VARIABLE]: undefined, [RUN_PARENT_VARIABLE]: runValue(parent) });

export const runOwnedEnv = (env: NodeJS.ProcessEnv = process.env): Record<string, string> => ({
  ...(env[RUN_VARIABLE] ? { [RUN_VARIABLE]: env[RUN_VARIABLE] } : {}),
  ...(env[TEST_SWEEP_ROOT_VARIABLE] ? { [TEST_SWEEP_ROOT_VARIABLE]: env[TEST_SWEEP_ROOT_VARIABLE] } : {}),
});

export const gone = (err: unknown): boolean => ['ENOENT', 'ESRCH'].includes((err as NodeJS.ErrnoException).code ?? '');
export const notOurs = (err: unknown): boolean => gone(err) || (err as NodeJS.ErrnoException).code === 'EACCES';

export async function readOr<T>(read: () => Promise<T>, unreadable: (err: unknown) => boolean): Promise<T | undefined> {
  try {
    return await read();
  } catch (err) {
    if (unreadable(err)) return undefined;
    throw err;
  }
}

export interface Stat { state: string; parent: number; group: number; started: string }

const statFrom = (text: string): Stat => {
  const fields = text.slice(text.lastIndexOf(')') + 2).split(' ');
  return { state: fields[0] ?? '', parent: Number(fields[1]), group: Number(fields[2]), started: fields[19] ?? '' };
};

export async function statOf(pid: number): Promise<Stat | undefined> {
  const text = await readOr(() => readFile(`/proc/${pid}/stat`, 'utf8'), gone);
  return text === undefined ? undefined : statFrom(text);
}

export function statNow(pid: number): Stat | undefined {
  try {
    return statFrom(readFileSync(`/proc/${pid}/stat`, 'utf8'));
  } catch (err) {
    if (gone(err)) return undefined;
    throw err;
  }
}

const living = (stat: Stat | undefined, started: string | undefined): boolean =>
  stat !== undefined && stat.state !== 'Z' && (started === undefined || stat.started === started);

export async function alive(pid: number, started?: string): Promise<boolean> {
  return living(await statOf(pid), started);
}

const USER_HZ = 100;

const bootedAt = async (): Promise<number> => Date.now() - Number((await readFile('/proc/uptime', 'utf8')).split(' ')[0]) * 1000;

export async function startedBy(pid: number, madeAt: number): Promise<boolean> {
  const stat = await statOf(pid);
  if (stat === undefined || !living(stat, undefined)) return false;
  return (await bootedAt()) + (Number(stat.started) / USER_HZ) * 1000 <= madeAt;
}

export interface ProcessId { pid: number; started: string }

export const aliveNow = (id: ProcessId): boolean => living(statNow(id.pid), id.started);

export const thisProcess = (): ProcessId => ({ pid: process.pid, started: statFrom(readFileSync('/proc/self/stat', 'utf8')).started });

const withParent = (run: TestRun, parent: string | undefined): TestRun => (parent === undefined ? run : { ...run, parent });

export async function runOf(pid: number, root: string, checkout: string, parent?: string): Promise<TestRun> {
  const stat = await statOf(pid);
  if (!stat) throw new Error(`process ${pid} is not running, so it cannot own a test run`);
  return withParent({ root, checkout, pid, started: stat.started }, parent);
}

export const thisProcessRun = (root: string, checkout: string, parent?: string): TestRun =>
  withParent({ root, checkout, ...thisProcess() }, parent);

export function ranBy(environ: string): { pid: number; started: string; checkout: string } | undefined {
  const entry = environ.split('\0').find((one) => one.startsWith(`${RUN_VARIABLE}=`));
  if (!entry) return undefined;
  const [pid = '', started = '', ...checkout] = entry.slice(RUN_VARIABLE.length + 1).split(':');
  return { pid: Number(pid), started, checkout: checkout.join(':') };
}

const INSIDE_A_RUN = `start it through npm run test:<suite> or a tier, which sets ${RUN_VARIABLE}`;

const hashOf = (value: string, length: number): string => createHash('sha256').update(value).digest('hex').slice(0, length);

export function runStamp(env: NodeJS.ProcessEnv): string {
  const value = env[RUN_VARIABLE];
  if (!value) throw new Error(`a run's stamp is known only inside a test run: ${INSIDE_A_RUN}`);
  const parent = env[RUN_PARENT_VARIABLE];
  return parent ? `k${hashOf(parent, 8)}${hashOf(value, 4)}` : `k${hashOf(value, 8)}`;
}

export function runOfEnv(env: NodeJS.ProcessEnv, root: string): TestRun {
  const maker = ranBy(`${RUN_VARIABLE}=${env[RUN_VARIABLE] ?? ''}`);
  if (!env[RUN_VARIABLE] || !maker || !maker.pid) throw new Error(`a world piece is applied only inside a test run, so a killed run's is found and removed: ${INSIDE_A_RUN}`);
  return withParent({ root, checkout: maker.checkout, pid: maker.pid, started: maker.started }, env[RUN_PARENT_VARIABLE]);
}

export function runDiskFolderOf(env: NodeJS.ProcessEnv, disk: string, name: string, made: string): string {
  const maker = ranBy(`${RUN_VARIABLE}=${env[RUN_VARIABLE] ?? ''}`);
  if (!env[RUN_VARIABLE] || !maker || !maker.pid) throw new Error(`${made} only inside a test run, so what it leaves is found once the run is gone: ${INSIDE_A_RUN}`);
  return join(runFolder({ root: disk, checkout: maker.checkout, pid: maker.pid, started: maker.started }), name);
}

export const vmFolderOf = (env: NodeJS.ProcessEnv, disk: string): string => runDiskFolderOf(env, disk, 'vms', 'a VM is made');
