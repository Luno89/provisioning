import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { holdFile, letGo } from './held-file.js';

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

export const readIfThere = (file: string): string | undefined => {
  try {
    return readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
};

export async function locked<T>(lock: string, what: string, work: () => Promise<T>): Promise<T> {
  const hold = await holdFile(lock, `the lock on ${what}`, () => {
    const holder = lockHolder(readIfThere(lock), running);
    console.log(`    waiting for ${what}, held by ${holder === undefined ? 'a run that has not yet written who it is' : `process ${holder}`}`);
  });
  try {
    writeFileSync(lock, String(process.pid));
    return await work();
  } finally {
    rmSync(lock, { force: true });
    await letGo(hold);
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
