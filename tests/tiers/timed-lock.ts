import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { alive, DISK_TESTS, runOf } from '@koala/environments';

export const TIMED_LOCK_HELD = 'KOALA_TIMED_LOCK_HELD';
export const TIMED_LOCKS = 'KOALA_TIMED_LOCKS';

export const timedLockFolder = (env: NodeJS.ProcessEnv): string => join(env[TIMED_LOCKS] ?? DISK_TESTS, 'timed-run');

export interface Holder { worktree: string; command: string; pid: number; started: string; since: string }

const LOCK = 'timed-run.lock';
const HOLDER = 'timed-run.holder.json';

const TAKE = 'exec 9>>"$1"; if ! flock -n 9; then echo waiting; flock 9; fi; echo held; exec cat >/dev/null';

export const waitingLine = (holder: Holder | undefined): string =>
  holder
    ? `waiting for the timed-run lock, held by pid ${holder.pid} running ${holder.command} in ${holder.worktree} since ${holder.since}`
    : 'waiting for the timed-run lock, held by a run that has not yet written who it is';

function holderIn(folder: string): Holder | undefined {
  try {
    return JSON.parse(readFileSync(join(folder, HOLDER), 'utf8')) as Holder;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
}

const holding = async (holder: Holder | undefined): Promise<Holder | undefined> =>
  holder && (await alive(holder.pid, holder.started)) ? holder : undefined;

export interface TimedRun { folder: string; worktree: string; command: string; env: NodeJS.ProcessEnv; say: (line: string) => void }

export async function holdTimedLock(run: TimedRun): Promise<void> {
  const inherited = run.env[TIMED_LOCK_HELD];
  if (inherited) {
    const holder = await holding(holderIn(run.folder));
    if (holder?.pid === Number(inherited)) return;
    throw new Error(`${TIMED_LOCK_HELD} says pid ${inherited} holds the timed-run lock in ${run.folder}, but it does not hold it`);
  }
  mkdirSync(run.folder, { recursive: true });
  const child = spawn('sh', ['-c', TAKE, 'sh', join(run.folder, LOCK)], { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: child.stdout });
  await new Promise<void>((done, failed) => {
    const ended = (code: number | null) => failed(new Error(`taking the timed-run lock in ${run.folder} ended (${code}) before it was held`));
    child.once('error', failed);
    child.once('exit', ended);
    lines.on('line', (line) => {
      if (line === 'waiting') {
        void holding(holderIn(run.folder)).then((holder) => run.say(waitingLine(holder)), failed);
        return;
      }
      if (line !== 'held') return;
      child.off('exit', ended);
      lines.close();
      child.stdout.destroy();
      done();
    });
  });
  const me = await runOf(process.pid, run.folder, run.worktree);
  const holder: Holder = { worktree: run.worktree, command: run.command, pid: process.pid, started: me.started, since: new Date().toISOString() };
  const file = join(run.folder, HOLDER);
  writeFileSync(`${file}.${process.pid}`, JSON.stringify(holder));
  renameSync(`${file}.${process.pid}`, file);
  run.env[TIMED_LOCK_HELD] = String(process.pid);
  child.unref();
  (child.stdin as unknown as { unref(): void }).unref();
}
