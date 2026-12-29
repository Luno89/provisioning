import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { alive, DISK_TESTS, runOf } from '@koala/environments';
import { dropWaiting, keepWaiting, runsDir } from '../lib/test-runs.js';

export const TIMED_LOCK_HELD = 'KOALA_TIMED_LOCK_HELD';
export const REFS_LOCK_HELD = 'KOALA_REFS_LOCK_HELD';
export const TIMED_LOCKS = 'KOALA_TIMED_LOCKS';

export type LockName = 'timed-run' | 'refs';

const HELD_VARIABLE: Record<LockName, string> = { 'timed-run': TIMED_LOCK_HELD, refs: REFS_LOCK_HELD };

export const lockFolder = (env: NodeJS.ProcessEnv, name: LockName): string => join(env[TIMED_LOCKS] ?? DISK_TESTS, name);
export const timedLockFolder = (env: NodeJS.ProcessEnv): string => lockFolder(env, 'timed-run');
export const refsLockFolder = (env: NodeJS.ProcessEnv): string => lockFolder(env, 'refs');

export interface Holder { worktree: string; command: string; pid: number; started: string; since: string }

const lockFile = (name: LockName): string => `${name}.lock`;
const holderFile = (name: LockName): string => `${name}.holder.json`;

const WOULD_WAIT = 200;
const NOT_FOUND = 127;

const TAKE = `exec 9>>"$1" || exit 1; flock -n -E ${WOULD_WAIT} 9; got=$?; if [ "$got" -eq ${WOULD_WAIT} ]; then echo waiting; flock 9 || exit $?; elif [ "$got" -ne 0 ]; then exit "$got"; fi; echo held; exec cat >/dev/null`;

export const notTakenLine = (code: number | null, said: string, name: LockName = 'timed-run'): string =>
  `the ${name} lock could not be taken: ${code === NOT_FOUND ? 'flock is not installed (util-linux gives it)' : `flock ended (${code})${said.trim() ? `: ${said.trim()}` : ''}`}`;

export const waitingLine = (holder: Holder | undefined, name: LockName = 'timed-run'): string =>
  holder
    ? `waiting for the ${name} lock, held by pid ${holder.pid} running ${holder.command} in ${holder.worktree} since ${holder.since}`
    : `waiting for the ${name} lock, held by a run that has not yet written who it is`;

function holderIn(folder: string, name: LockName): Holder | undefined {
  try {
    return JSON.parse(readFileSync(join(folder, holderFile(name)), 'utf8')) as Holder;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
}

const holding = async (holder: Holder | undefined): Promise<Holder | undefined> =>
  holder && (await alive(holder.pid, holder.started)) ? holder : undefined;

export const timedRunHolder = (env: NodeJS.ProcessEnv): Promise<Holder | undefined> => holding(holderIn(timedLockFolder(env), 'timed-run'));

export interface TimedRun { folder: string; worktree: string; command: string; env: NodeJS.ProcessEnv; say: (line: string) => void }
export interface NamedRun extends TimedRun { name: LockName }

export const holdTimedLock = (run: TimedRun): Promise<void> => holdLock({ ...run, name: 'timed-run' });

export async function holdLock(run: NamedRun): Promise<void> {
  const { name } = run;
  const variable = HELD_VARIABLE[name];
  const inherited = run.env[variable];
  if (inherited) {
    const holder = await holding(holderIn(run.folder, name));
    if (holder?.pid === Number(inherited)) return;
    throw new Error(`${variable} says pid ${inherited} holds the ${name} lock in ${run.folder}, but it does not hold it`);
  }
  mkdirSync(run.folder, { recursive: true });
  const child = spawn('sh', ['-c', TAKE, 'sh', join(run.folder, lockFile(name))], { stdio: ['pipe', 'pipe', 'pipe'] });
  const lines = createInterface({ input: child.stdout });
  let said = '';
  const hear = (chunk: Buffer): void => { said += chunk.toString(); };
  child.stderr.on('data', hear);
  const runs = runsDir();
  await new Promise<void>((done, failed) => {
    const ended = (code: number | null) => failed(new Error(`${notTakenLine(code, said, name)}, in ${run.folder}`));
    child.once('error', failed);
    child.once('close', ended);
    lines.on('line', (line) => {
      if (line === 'waiting') {
        keepWaiting(runs, process.pid, `the ${name} lock`);
        void holding(holderIn(run.folder, name)).then((holder) => run.say(waitingLine(holder, name)), failed);
        return;
      }
      if (line !== 'held') return;
      child.off('close', ended);
      lines.close();
      child.stdout.destroy();
      child.stderr.off('data', hear);
      child.stderr.destroy();
      done();
    });
  }).finally(() => dropWaiting(runs, process.pid));
  const me = await runOf(process.pid, run.folder, run.worktree);
  const holder: Holder = { worktree: run.worktree, command: run.command, pid: process.pid, started: me.started, since: new Date().toISOString() };
  const file = join(run.folder, holderFile(name));
  writeFileSync(`${file}.${process.pid}`, JSON.stringify(holder));
  renameSync(`${file}.${process.pid}`, file);
  run.env[variable] = String(process.pid);
  child.unref();
  (child.stdin as unknown as { unref(): void }).unref();
}
