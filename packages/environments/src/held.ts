import { spawn } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Progress, Provider, ServiceContext } from '@koala/provision';
import { RECORD } from './applied.js';
import { alive, gone, notOurs, ranBy, readOr, RUN_VARIABLE } from './run.js';

export type CommandLine = readonly string[];

export async function commandLineOf(pid: number): Promise<CommandLine> {
  return (await readOr(() => readFile(`/proc/${pid}/cmdline`, 'utf8'), gone))?.split('\0') ?? [];
}

export const argumentAfter = (cmdline: CommandLine, flag: string): string | undefined => {
  const at = cmdline.indexOf(flag);
  return at < 0 ? undefined : cmdline[at + 1];
};

export async function processNaming(names: (cmdline: CommandLine) => boolean): Promise<number | undefined> {
  for (const name of await readdir('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    if (names(await commandLineOf(Number(name)))) return Number(name);
  }
  return undefined;
}

export function processEnded(pid: number, what: string): Promise<void> {
  return new Promise((done, failed) => {
    const child = spawn('waitpid', ['--exited', String(pid)], { stdio: ['ignore', 'ignore', 'pipe'] });
    let said = '';
    child.stderr.on('data', (chunk: Buffer) => { said += chunk.toString(); });
    child.once('error', (err: NodeJS.ErrnoException) => failed(err.code === 'ENOENT' ? new Error(`waitpid is not installed (util-linux gives it), so the end of ${what}, cannot be waited for`) : err));
    child.once('close', (code, signal) => (code === 0 ? done() : failed(new Error(`waitpid ended (${code ?? signal}) waiting for the end of ${what}${said.trim() ? `: ${said.trim()}` : ''}`))));
  });
}

async function runFolderHolding(place: string): Promise<{ pid: number; started: string } | undefined> {
  for (let at = dirname(place); at !== dirname(at); at = dirname(at)) {
    const record = await readOr(() => readFile(join(at, RECORD), 'utf8'), gone);
    if (record !== undefined) return JSON.parse(record) as { pid: number; started: string };
  }
  return undefined;
}

type Judged = { stop: true } | { refused: string };

async function judged(held: { name: string; pid: number; place: string }, env: NodeJS.ProcessEnv): Promise<Judged> {
  const { pid } = held;
  const environ = await readOr(() => readFile(`/proc/${pid}/environ`, 'utf8'), notOurs);
  if (environ === undefined) return (await alive(pid)) ? { refused: `${held.name} ${pid} holds ${held.place} for a process of another user, no test run's, so it is not this run's to stop` } : { stop: true };
  const own = ranBy(`${RUN_VARIABLE}=${env[RUN_VARIABLE] ?? ''}`);
  const maker = ranBy(environ) ?? await runFolderHolding(held.place);
  if (!maker) return { refused: `${held.name} ${pid} holds ${held.place}, and whose it is cannot be told: it carries no test run and ${held.place} is in no run's folder. Stop it with kill ${pid} if it is a test's; the next sweep then removes the rest` };
  if (own && own.pid === maker.pid && own.started === maker.started) return { stop: true };
  return (await alive(maker.pid, maker.started)) ? { refused: `${held.name} ${pid} holds ${held.place} for test run ${maker.pid}, which is live, so it is not this run's to stop` } : { stop: true };
}

export async function stopHeld(held: { name: string; pid: number; place: string }, progress: Progress, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const { pid } = held;
  const what = `${held.name} ${pid}, which held ${held.place}`;
  const judgement = await judged(held, env);
  if ('refused' in judgement) throw new Error(judgement.refused);
  const ended = processEnded(pid, what);
  try {
    process.kill(pid, 'SIGTERM');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err;
  }
  await ended;
  progress.line(`stopped ${what}`);
}

export interface PlacedProcess<Place> extends Provider<ServiceContext> {
  place: Place;
  address(): string;
  pid(): number;
  onEnded(listener: (why: string) => void): void;
  stop(ctx: ServiceContext, progress: Progress): Promise<void>;
  remove(ctx: ServiceContext, progress: Progress): Promise<void>;
}
