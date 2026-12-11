import { readdir, readFile } from 'node:fs/promises';
import { untilFound, waiting, type Progress, type Provider, type ServiceContext } from '@koala/provision';
import { alive, gone, readOr } from './run.js';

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

export async function stopHeld(ctx: ServiceContext, pid: number, what: string, progress: Progress): Promise<void> {
  try {
    process.kill(pid, 'SIGTERM');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err;
  }
  await untilFound(`${what} to stop`, async () => ((await alive(pid)) ? waiting('it still runs') : true), undefined, ctx.probing);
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
