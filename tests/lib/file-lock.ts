import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import { until, waiting } from './until.js';

export function lockHolder(held: string | undefined, running: (pid: number) => boolean): number | undefined {
  const pid = Number(held?.trim());
  return Number.isInteger(pid) && pid > 0 && running(pid) ? pid : undefined;
}

export const running = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export const readIfThere = (file: string): string | undefined => (existsSync(file) ? readFileSync(file, 'utf8') : undefined);

export async function locked<T>(lock: string, what: string, work: () => Promise<T>): Promise<T> {
  for (;;) {
    try {
      const fd = openSync(lock, 'wx');
      writeSync(fd, String(process.pid));
      closeSync(fd);
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      const holder = lockHolder(readIfThere(lock), running);
      if (holder === undefined) {
        rmSync(lock, { force: true });
        continue;
      }
      await until(`${what}, which process ${holder} is making`, async () => {
        if (!existsSync(lock)) return true;
        return lockHolder(readIfThere(lock), running) === undefined ? true : waiting(`process ${holder} still makes it`);
      }, async () => undefined);
    }
  }
  try {
    return await work();
  } finally {
    rmSync(lock, { force: true });
  }
}

export async function keptOnce(target: string, what: string, build: (into: string) => Promise<void>): Promise<'found' | 'built'> {
  mkdirSync(dirname(target), { recursive: true });
  return locked(`${target}.lock`, what, async () => {
    if (existsSync(target)) return 'found';
    const partial = `${target}.partial`;
    try {
      await build(partial);
      renameSync(partial, target);
    } finally {
      rmSync(partial, { force: true });
    }
    return 'built';
  });
}
