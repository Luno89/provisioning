import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { processScratch, scratchFolder, withScratch, writePrivate, writeWhole } from './files.js';

const kubeconfig = (user: string) => `apiVersion: v1\nusers:\n- name: ${user}\n  user:\n    client-key-data: ${'k'.repeat(3000)}\n`;

describe('a file only its owner reads', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'private-file-')); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  it('is written readable by its owner alone, even over one that was readable by everyone', async () => {
    const path = join(dir, 'kubeconfig');
    writeFileSync(path, 'old', { mode: 0o644 });
    await writePrivate(path, 'apiVersion: v1');
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readFileSync(path, 'utf8')).toBe('apiVersion: v1');
  });

  it('is replaced whole, so a reader that opened it before still reads what it opened, and leaves nothing beside it', async () => {
    const path = join(dir, 'kubeconfig');
    await writePrivate(path, kubeconfig('before'));
    const fd = openSync(path, 'r');
    try {
      await writePrivate(path, kubeconfig('after'));
      const buffer = Buffer.alloc(8192);
      const read = readSync(fd, buffer, 0, buffer.length, 0);
      expect(buffer.subarray(0, read).toString('utf8')).toBe(kubeconfig('before'));
    } finally {
      closeSync(fd);
    }
    expect(readFileSync(path, 'utf8')).toBe(kubeconfig('after'));
    expect(readdirSync(dir)).toEqual(['kubeconfig']);
  });

  it('never shows a reader an empty or partial file while it is rewritten over and over', async () => {
    const path = join(dir, 'kubeconfig');
    const versions = [kubeconfig('a'), kubeconfig('b')];
    await writePrivate(path, versions[0]!);
    let writing = true;
    const writer = (async () => {
      for (let i = 0; i < 2000; i++) await writePrivate(path, versions[i % 2]!);
      writing = false;
    })();
    const seen = new Set<string>();
    const reader = async () => {
      while (writing) seen.add(await readFile(path, 'utf8'));
    };
    await Promise.all([writer, reader(), reader(), reader()]);
    expect([...seen].filter((content) => !versions.includes(content)).map((content) => content.length)).toEqual([]);
  });

  it('takes several writers at once, ending with one whole version and nothing left beside it', async () => {
    const path = join(dir, 'kubeconfig');
    const versions = Array.from({ length: 20 }, (_, i) => kubeconfig(`writer-${i}`));
    await Promise.all(versions.map((content) => writePrivate(path, content)));
    expect(versions).toContain(readFileSync(path, 'utf8'));
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir)).toEqual(['kubeconfig']);
  });

  it('is made only where there is none yet when asked so, leaving the one already there as it was and nothing beside it', async () => {
    const path = join(dir, 'secret');
    await writePrivate(path, 'first', { replace: false });
    await expect(writePrivate(path, 'second', { replace: false })).rejects.toMatchObject({ code: 'EEXIST' });
    expect(readFileSync(path, 'utf8')).toBe('first');
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir)).toEqual(['secret']);
  });

  it('keeps bytes as they were given', async () => {
    const path = join(dir, 'key');
    const bytes = Buffer.from([0, 1, 2, 250, 255]);
    await writePrivate(path, bytes);
    expect(readFileSync(path)).toEqual(bytes);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });
});

describe('a file written whole for others to read', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'whole-file-')); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  it('ends with the mode asked for over one that had another, and nothing beside it', async () => {
    const path = join(dir, 'koala.service');
    writeFileSync(path, 'old', { mode: 0o600 });
    await writeWhole(path, '[Unit]', 0o644);
    expect(statSync(path).mode & 0o777).toBe(0o644);
    expect(readFileSync(path, 'utf8')).toBe('[Unit]');
    expect(readdirSync(dir)).toEqual(['koala.service']);
  });
});

describe('a scratch folder for one piece of work', () => {
  it('is gone once the work is done, and the work gets back what it made', async () => {
    let seen = '';
    const answer = await withScratch('koala-files-test', async (scratch) => {
      seen = scratch;
      writeFileSync(join(scratch, 'made'), 'x');
      return readFileSync(join(scratch, 'made'), 'utf8');
    });
    expect(answer).toBe('x');
    expect(seen).not.toBe('');
    expect(existsSync(seen)).toBe(false);
  });

  it('is gone when the work fails too, and the failure is the work\'s own', async () => {
    let seen = '';
    await expect(withScratch('koala-files-test', async (scratch) => {
      seen = scratch;
      writeFileSync(join(scratch, 'made'), 'x');
      throw new Error('the work broke');
    })).rejects.toThrow('the work broke');
    expect(seen).not.toBe('');
    expect(existsSync(seen)).toBe(false);
  });

  it('is readable by its owner alone and lives in the process\'s own scratch folder, which goes when the process ends', async () => {
    const [mode, inside] = await withScratch('koala-files-test', async (scratch) => [statSync(scratch).mode & 0o777, scratch.startsWith(`${processScratch('koala-scratch')}/`)] as const);
    expect(mode).toBe(0o700);
    expect(inside).toBe(true);
  });

  it('can be made under a folder of the caller\'s, and is gone from there afterwards too', async () => {
    const under = mkdtempSync(join(tmpdir(), 'scratch-under-'));
    try {
      const seen = await withScratch('koala-files-test', async (scratch) => scratch, { under });
      expect(seen.startsWith(`${under}/`)).toBe(true);
      expect(readdirSync(under)).toEqual([]);
    } finally {
      rmSync(under, { recursive: true, force: true });
    }
  });

  it('can be held by work that removes it itself, still inside the process\'s own scratch folder', () => {
    const folder = scratchFolder('koala-files-test');
    try {
      expect(folder.startsWith(`${processScratch('koala-scratch')}/`)).toBe(true);
      expect(statSync(folder).mode & 0o777).toBe(0o700);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe('a scratch folder for the life of the process', () => {
  it('is one folder for the whole process, readable by its owner alone', () => {
    const prefix = `koala-files-${randomUUID()}`;
    const folder = processScratch(prefix);
    try {
      expect(processScratch(prefix)).toBe(folder);
      expect(folder.startsWith(join(tmpdir(), `${prefix}-${process.pid}-`))).toBe(true);
      expect(folder.length).toBeGreaterThan(join(tmpdir(), `${prefix}-${process.pid}-`).length);
      expect(statSync(folder).mode & 0o777).toBe(0o700);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('is gone when the process ends', () => {
    const before = new Set(process.listeners('exit'));
    const folder = processScratch(`koala-files-${randomUUID()}`);
    const added = process.listeners('exit').filter((listener) => !before.has(listener));
    try {
      writeFileSync(join(folder, 'kubeconfig'), 'secret');
      expect(added).toHaveLength(1);
      for (const listener of added) listener.call(process, 0);
      expect(existsSync(folder)).toBe(false);
    } finally {
      for (const listener of added) process.removeListener('exit', listener);
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('clears away what processes no longer running left, and leaves a running one\'s alone', () => {
    const prefix = `koala-files-${randomUUID()}`;
    const goneLegacy = join(tmpdir(), `${prefix}-2147483646`);
    const goneRandom = join(tmpdir(), `${prefix}-2147483645-abc123`);
    const running = join(tmpdir(), `${prefix}-${process.ppid}-xyz`);
    const other = join(tmpdir(), `${prefix}-not-a-process`);
    for (const folder of [goneLegacy, goneRandom, running, other]) mkdirSync(folder);
    writeFileSync(join(goneLegacy, 'kubeconfig-a'), 'secret');
    writeFileSync(join(goneRandom, 'kubeconfig-b'), 'secret');
    try {
      rmSync(processScratch(prefix), { recursive: true, force: true });
      expect(existsSync(goneLegacy)).toBe(false);
      expect(existsSync(goneRandom)).toBe(false);
      expect(existsSync(running)).toBe(true);
      expect(existsSync(other)).toBe(true);
    } finally {
      for (const folder of [running, other]) rmSync(folder, { recursive: true, force: true });
    }
  });
});
