import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ScopeError } from '@koala/engine-core';
import { createLocalFsDriver } from './local-fs-driver.js';

let root: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'local-fs-driver-unit-'));
  await fs.mkdir(path.join(root, 'project/src'), { recursive: true });
  await fs.writeFile(path.join(root, 'project/src/a.ts'), 'export const a = 1;\n');
  await fs.writeFile(path.join(root, 'secret.txt'), 'do not read me\n');
});

afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

const inProject = () => createLocalFsDriver({ rootDir: root, deviceId: 'tallgeese', scope: { path: 'project' }, hides: async () => [] });

describe('an agent working on files in one project of a machine', () => {
  it('reads, writes and lists from the project\'s own folder, not the machine\'s root', async () => {
    const driver = inProject();
    expect(await driver.readFile('src/a.ts')).toBe('export const a = 1;\n');
    await driver.writeFile('docs/new.md', 'hello');
    expect(await fs.readFile(path.join(root, 'project/docs/new.md'), 'utf8')).toBe('hello');
    await fs.mkdir(path.join(root, 'project/.git'));
    const entries = await driver.listDir('.');
    expect(entries.sort((one, other) => one.name.localeCompare(other.name))).toEqual([{ name: 'docs', type: 'dir' }, { name: 'src', type: 'dir' }]);
  });

  it('deletes a folder with everything in it, and nothing beside it', async () => {
    await inProject().writeFile('docs/new.md', 'hello');
    await inProject().deleteFile('src');
    expect(await fs.readdir(path.join(root, 'project'))).toEqual(['docs']);
  });

  it('cannot reach another folder of the machine by its path or through a link', async () => {
    const driver = inProject();
    await fs.symlink('../secret.txt', path.join(root, 'project/up.txt'));
    await expect(driver.readFile('../secret.txt')).rejects.toThrow(ScopeError);
    await expect(driver.readFile('up.txt')).rejects.toThrow('"up.txt" goes through a link that leads outside the workspace');
    await expect(driver.writeFile('up.txt', 'overwritten')).rejects.toThrow('"up.txt" goes through a link that leads outside the workspace');
    expect(await fs.readFile(path.join(root, 'secret.txt'), 'utf8')).toBe('do not read me\n');
  });

  it('cannot read, write, list or delete what the person hid in it, nor delete a folder that holds it', async () => {
    await fs.mkdir(path.join(root, 'project/src/private'));
    await fs.writeFile(path.join(root, 'project/src/private/plan.md'), 'PRIVATE');
    await fs.symlink('src/private', path.join(root, 'project/way-in'));
    const driver = createLocalFsDriver({ rootDir: root, deviceId: 'tallgeese', scope: { path: 'project' }, hides: async () => [path.join(root, 'project/src/private')] });
    const refused = 'which you hid on this machine in My Machines';
    await expect(driver.readFile('src/private/plan.md')).rejects.toThrow(refused);
    await expect(driver.readFile('way-in/plan.md')).rejects.toThrow(refused);
    await expect(driver.writeFile('src/private/new.md', 'x')).rejects.toThrow(refused);
    await expect(driver.listDir('src/private')).rejects.toThrow(refused);
    await expect(driver.deleteFile('src/private/plan.md')).rejects.toThrow(refused);
    await expect(driver.deleteFile('src')).rejects.toThrow(refused);
    expect(await fs.readdir(path.join(root, 'project/src/private'))).toEqual(['plan.md']);
    expect(await driver.readFile('src/a.ts')).toBe('export const a = 1;\n');
  });

  it('cannot delete the project itself', async () => {
    await expect(inProject().deleteFile('src/..')).rejects.toThrow('is the workspace itself, which is never deleted');
    expect(await fs.readFile(path.join(root, 'project/src/a.ts'), 'utf8')).toBe('export const a = 1;\n');
  });
});
