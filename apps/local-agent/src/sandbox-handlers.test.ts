import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { deleteLocalFile, listLocalDir, readLocalFile, writeLocalFile, type LocalPlace } from './sandbox-handlers.js';

const LEADS_OUT = (shown: string) => ({ error: `"${shown}" goes through a link that leads outside the workspace, so it is refused` });
const NOT_THERE = { error: expect.stringMatching(/^ENOENT: no such file or directory/) as string };

let base: string;
let root: string;
let outside: string;

beforeEach(async () => {
  base = await fs.mkdtemp(path.join(os.tmpdir(), 'sandbox-handlers-unit-'));
  root = path.join(base, 'root');
  outside = path.join(base, 'outside');
  await fs.mkdir(root);
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, 'id_ed25519'), 'PRIVATE KEY\n');
});

afterEach(async () => { await fs.rm(base, { recursive: true, force: true }); });

const at = (rootDir: string, hides: string[] = []): LocalPlace => ({ rootDir, hides });

describe('files a person hid on their machine', () => {
  it('are neither read, written, listed nor deleted, and each says so', async () => {
    await fs.mkdir(path.join(root, 'private'));
    await fs.writeFile(path.join(root, 'private/plan.md'), 'PRIVATE');
    const place = at(root, [path.join(root, 'private')]);
    const refused = { error: expect.stringContaining('which you hid on this machine in My Machines') as string };
    expect(await readLocalFile(place, 'private/plan.md')).toEqual(refused);
    expect(await writeLocalFile(place, 'private/plan.md', 'x')).toEqual(refused);
    expect(await listLocalDir(place, 'private')).toEqual(refused);
    expect(await deleteLocalFile(place, 'private/plan.md')).toEqual(refused);
    expect(await fs.readFile(path.join(root, 'private/plan.md'), 'utf8')).toBe('PRIVATE');
  });
});

describe('files a project keeps on a person\'s machine', () => {
  it('hands back what was written, in folders made for it, and lists it without the git history', async () => {
    expect(await writeLocalFile(at(root),'docs/deep/note.md', 'hello')).toBeUndefined();
    await fs.mkdir(path.join(root, 'docs/.git'));
    expect(await readLocalFile(at(root),'docs/deep/note.md')).toEqual({ content: 'hello' });
    expect(await listLocalDir(at(root),'docs')).toEqual({ entries: [{ name: 'deep', path: 'docs/deep', type: 'dir' }] });
    expect(await listLocalDir(at(root),'docs/deep')).toEqual({ entries: [{ name: 'note.md', path: 'docs/deep/note.md', type: 'file' }] });
  });

  it('writes over a longer file whole, leaving none of the old text behind', async () => {
    await writeLocalFile(at(root),'note.md', 'a much longer first draft');
    await writeLocalFile(at(root),'note.md', 'short');
    expect(await readLocalFile(at(root),'note.md')).toEqual({ content: 'short' });
  });

  it('deletes the file asked for and says so when it is already gone', async () => {
    await writeLocalFile(at(root),'a.txt', 'bye');
    await writeLocalFile(at(root),'b.txt', 'stays');
    expect(await deleteLocalFile(at(root),'a.txt')).toBeUndefined();
    expect(await listLocalDir(at(root),'')).toEqual({ entries: [{ name: 'b.txt', path: 'b.txt', type: 'file' }] });
    expect(await deleteLocalFile(at(root),'a.txt')).toEqual(NOT_THERE);
  });

  it('answers with the reason when what is asked for is not there', async () => {
    expect(await readLocalFile(at(root),'missing.txt')).toEqual(NOT_THERE);
    expect(await listLocalDir(at(root),'ghost')).toEqual(NOT_THERE);
  });

  it('refuses a path that climbs out of the root, for each thing that can be done to a file', async () => {
    const refused = { error: 'Path "../outside/id_ed25519" escapes the root directory' };
    expect(await readLocalFile(at(root),'../outside/id_ed25519')).toEqual(refused);
    expect(await writeLocalFile(at(root),'../outside/id_ed25519', 'x')).toEqual(refused);
    expect(await listLocalDir(at(root),'../outside/id_ed25519')).toEqual(refused);
    expect(await deleteLocalFile(at(root),'../outside/id_ed25519')).toEqual(refused);
    expect(await fs.readFile(path.join(outside, 'id_ed25519'), 'utf8')).toBe('PRIVATE KEY\n');
  });

  it('refuses to go through a link out of the root, and leaves what it points at alone', async () => {
    await fs.symlink(outside, path.join(root, 'cfg'));
    expect(await readLocalFile(at(root),'cfg/id_ed25519')).toEqual(LEADS_OUT('cfg/id_ed25519'));
    expect(await writeLocalFile(at(root),'cfg/new/.bashrc', 'x')).toEqual(LEADS_OUT('cfg/new/.bashrc'));
    expect(await listLocalDir(at(root),'cfg')).toEqual(LEADS_OUT('cfg'));
    expect(await deleteLocalFile(at(root),'cfg/id_ed25519')).toEqual(LEADS_OUT('cfg/id_ed25519'));
    expect(await fs.readdir(outside)).toEqual(['id_ed25519']);
  });

  it('refuses to make a file outside through a link that points at nothing yet', async () => {
    await fs.symlink(path.join(outside, 'authorized_keys'), path.join(root, 'notes.md'));
    expect(await writeLocalFile(at(root),'notes.md', 'ssh-ed25519 mine')).toEqual(LEADS_OUT('notes.md'));
    expect(await fs.readdir(outside)).toEqual(['id_ed25519']);
  });

  it('never deletes the workspace itself or its git history', async () => {
    await fs.mkdir(path.join(root, '.git'));
    await fs.writeFile(path.join(root, '.git/HEAD'), 'ref: refs/heads/main\n');
    expect(await deleteLocalFile(at(root),'.')).toEqual({ error: '"." is the workspace itself, which is never deleted' });
    expect(await deleteLocalFile(at(root),'.git/HEAD')).toEqual({ error: '".git/HEAD" is the workspace\'s git history, which is never deleted' });
    expect(await fs.readFile(path.join(root, '.git/HEAD'), 'utf8')).toBe('ref: refs/heads/main\n');
  });
});
