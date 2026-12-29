import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { containedPath, readContained, writeContained } from './workspace-path.js';

let base: string;
let root: string;
beforeEach(async () => {
  base = await realpath(await mkdtemp(path.join(os.tmpdir(), 'workspace-path-')));
  root = path.join(base, 'work');
  await mkdir(path.join(root, 'docs'), { recursive: true });
  await mkdir(path.join(base, 'keys'));
  await writeFile(path.join(root, 'docs/notes.md'), 'the work');
  await writeFile(path.join(base, 'keys/notes.md'), 'PRIVATE');
});
afterEach(async () => { await rm(base, { recursive: true, force: true }); });

const swapped = async (): Promise<string> => {
  const checked = await containedPath(root, path.join(root, 'docs/notes.md'), 'docs/notes.md');
  await rename(path.join(root, 'docs'), path.join(root, 'moved'));
  await symlink(path.join(base, 'keys'), path.join(root, 'docs'));
  return checked;
};

describe('a folder a running agent swaps for a link between Koala checking it and opening a file in it', () => {
  it('gives the agent nothing of where the link leads', async () => {
    const checked = await swapped();
    await expect(readContained(checked)).rejects.toThrow('moved while Koala was opening it');
  });

  it('has nothing written or emptied where the link leads', async () => {
    const checked = await swapped();
    await expect(writeContained(checked, 'overwritten')).rejects.toThrow('moved while Koala was opening it');
    expect(await readFile(path.join(base, 'keys/notes.md'), 'utf8')).toBe('PRIVATE');
  });

  it('is read and replaced whole when nothing moved', async () => {
    const file = path.join(root, 'docs/notes.md');
    expect(await readContained(file)).toBe('the work');
    await writeContained(file, 'new');
    expect(await readContained(file)).toBe('new');
  });
});
