import { readdir, readFile } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { nodeProcesses } from '@koala/engine-core/node-processes';
import { ProcessNotStarted, type ProcessResult, type Processes } from '@koala/engine-core/processes';
import type { Progress, Provider, ServiceContext } from '@koala/provision';
import { cutRunIsGone, RECORD_CUT, runRecordIn } from './applied.js';
import { alive, gone, notOurs, pidOfRunFolder, ranBy, readOr, RUN_VARIABLE } from './run.js';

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

export async function processEnded(pid: number, what: string, processes: Processes = nodeProcesses): Promise<void> {
  let ended: ProcessResult;
  try {
    ended = await processes.run({ command: 'waitpid', args: ['--exited', String(pid)] });
  } catch (err) {
    if (err instanceof ProcessNotStarted && err.code === 'ENOENT') throw new Error(`waitpid is not installed (util-linux gives it), so the end of ${what}, cannot be waited for`, { cause: err });
    throw err;
  }
  const said = ended.stderr.trim();
  if (ended.code !== 0) throw new Error(`waitpid ended (${ended.signal ?? ended.code}) waiting for the end of ${what}${said ? `: ${said}` : ''}`);
}

export type HoldingRun = { pid: number; started: string } | { pid: number; gone: string };

async function cutRunOf(folder: string): Promise<HoldingRun> {
  const pid = pidOfRunFolder(basename(folder));
  if (pid === undefined) throw new Error(`the test run record in ${folder} was cut short, as by a power cut, and the folder is not named by a run's process, so whose it is cannot be told: remove ${folder} if no test run is using it`);
  await cutRunIsGone(folder, pid);
  return { pid, gone: RECORD_CUT };
}

export async function runFolderHolding(place: string): Promise<HoldingRun | undefined> {
  for (let at = dirname(place); at !== dirname(at); at = dirname(at)) {
    const record = await runRecordIn(at);
    if (record) return 'whole' in record ? record.whole : cutRunOf(at);
  }
  return undefined;
}

type Judged = { stop: true; whose?: string } | { refused: string };

async function judged(held: { name: string; pid: number; place: string }, env: NodeJS.ProcessEnv): Promise<Judged> {
  const { pid } = held;
  const environ = await readOr(() => readFile(`/proc/${pid}/environ`, 'utf8'), notOurs);
  if (environ === undefined) return (await alive(pid)) ? { refused: `${held.name} ${pid} holds ${held.place} for a process of another user, no test run's, so it is not this run's to stop` } : { stop: true };
  const own = ranBy(`${RUN_VARIABLE}=${env[RUN_VARIABLE] ?? ''}`);
  const maker = ranBy(environ) ?? await runFolderHolding(held.place);
  if (!maker) return { refused: `${held.name} ${pid} holds ${held.place}, and whose it is cannot be told: it carries no test run and ${held.place} is in no run's folder. Stop it with kill ${pid} if it is a test's; the next sweep then removes the rest` };
  if ('gone' in maker) return { stop: true, whose: `gone test run ${maker.pid} (${maker.gone})` };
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
  progress.line(`stopped ${what}${judgement.whose === undefined ? '' : ` for ${judgement.whose}`}`);
}

export interface PlacedProcess<Place> extends Provider<ServiceContext> {
  place: Place;
  address(): string;
  pid(): number;
  onEnded(listener: (why: string) => void): void;
  stop(ctx: ServiceContext, progress: Progress): Promise<void>;
  remove(ctx: ServiceContext, progress: Progress): Promise<void>;
}
