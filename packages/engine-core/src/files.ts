import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { link, open, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface WholeWrite {
  replace?: boolean;
}

export async function writeWhole(path: string, content: string | Uint8Array, mode: number, options: WholeWrite = {}): Promise<void> {
  const staged = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    const file = await open(staged, 'wx', mode);
    try {
      await file.chmod(mode);
      await file.writeFile(content);
      await file.sync();
    } finally {
      await file.close();
    }
    if (options.replace === false) await link(staged, path);
    else await rename(staged, path);
  } finally {
    await rm(staged, { force: true });
  }
}

export const writePrivate = (path: string, content: string | Uint8Array, options: WholeWrite = {}): Promise<void> => writeWhole(path, content, 0o600, options);

const running = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
};

const held = new Map<string, string>();

function sweepLeftBy(prefix: string, root: string): void {
  for (const name of readdirSync(root)) {
    if (!name.startsWith(`${prefix}-`)) continue;
    const match = /^(\d+)(?:-.+)?$/.exec(name.slice(prefix.length + 1));
    if (!match) continue;
    const pid = Number(match[1]);
    if (pid === process.pid || running(pid)) continue;
    try {
      rmSync(join(root, name), { recursive: true, force: true });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'EPERM' && code !== 'EACCES') throw err;
    }
  }
}

export function processScratch(prefix: string): string {
  const root = tmpdir();
  const known = held.get(prefix);
  if (known) {
    mkdirSync(known, { recursive: true, mode: 0o700 });
    return known;
  }
  sweepLeftBy(prefix, root);
  const folder = mkdtempSync(join(root, `${prefix}-${process.pid}-`));
  held.set(prefix, folder);
  process.once('exit', () => { rmSync(folder, { recursive: true, force: true }); });
  return folder;
}

export const scratchFolder = (prefix: string, under: string = processScratch('koala-scratch')): string => mkdtempSync(join(under, `${prefix}-`));

export interface ScratchPlace {
  under?: string | undefined;
}

export async function withScratch<T>(prefix: string, use: (folder: string) => Promise<T>, place: ScratchPlace = {}): Promise<T> {
  const folder = scratchFolder(prefix, place.under);
  try {
    return await use(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
