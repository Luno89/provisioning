import { readdir, readFile } from 'node:fs/promises';
import { waiting, waitUntil, type Progress, type Provider, type ServiceContext } from '@koala/provision';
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

async function whoseRunLives(pid: number, env: NodeJS.ProcessEnv): Promise<string | undefined> {
  const environ = await readOr(() => readFile(`/proc/${pid}/environ`, 'utf8'), notOurs);
  if (environ === undefined) return (await alive(pid)) ? 'a process of another user, no test run\'s' : undefined;
  const maker = ranBy(environ);
  if (!maker) return 'a process no test run started';
  const own = ranBy(`${RUN_VARIABLE}=${env[RUN_VARIABLE] ?? ''}`);
  if (own && own.pid === maker.pid && own.started === maker.started) return undefined;
  return (await alive(maker.pid, maker.started)) ? `test run ${maker.pid}, which is live` : undefined;
}

export async function stopHeld(ctx: ServiceContext, held: { name: string; pid: number; place: string }, progress: Progress, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const { pid } = held;
  const what = `${held.name} ${pid}, which held ${held.place}`;
  const whose = await whoseRunLives(pid, env);
  if (whose !== undefined) throw new Error(`${held.name} ${pid} holds ${held.place} for ${whose}, so it is not this run's to stop`);
  try {
    process.kill(pid, 'SIGTERM');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err;
  }
  await waitUntil(`${what} to stop`, async () => ((await alive(pid)) ? waiting('it still runs') : true), undefined, ctx.wait);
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
