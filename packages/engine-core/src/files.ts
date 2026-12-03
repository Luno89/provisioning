import { randomUUID } from 'node:crypto';
import { link, open, rename, rm } from 'node:fs/promises';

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
