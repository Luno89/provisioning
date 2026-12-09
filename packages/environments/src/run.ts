import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const RUN_VARIABLE = 'KOALA_TEST_RUN';
export const WORLD_VARIABLE = 'KOALA_TEST_WORLD';
export const TESTS_FOLDER = 'koala-tests';
export const DISK_TESTS = join(homedir(), '.cache', TESTS_FOLDER);

export interface TestRun {
  root: string;
  checkout: string;
  pid: number;
  started: string;
}

export const checkoutKey = (checkout: string): string => createHash('sha256').update(checkout).digest('hex').slice(0, 12);
export const checkoutFolder = (root: string, checkout: string): string => join(root, checkoutKey(checkout));
export const runFolder = (run: TestRun): string => join(checkoutFolder(run.root, run.checkout), String(run.pid));
export const runEnv = (run: TestRun): Record<string, string> => ({ [RUN_VARIABLE]: `${run.pid}:${run.started}:${run.checkout}` });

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

export interface Stat { state: string; parent: number; started: string }

export async function statOf(pid: number): Promise<Stat | undefined> {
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

export function ranBy(environ: string): { pid: number; started: string; checkout: string } | undefined {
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
