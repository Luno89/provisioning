import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ProcessRun } from '@koala/engine-core/processes';
import { recordingProcesses } from '@koala/engine-core/testing/processes';
import { QUIET_REPOSITORY, createMachineGit, remoteFor } from './machine-git.js';

let root: string;
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim();

const seeded = async (branch: string, [file, content]: [string, string] = ['README.md', 'labels\n']) => {
  root = await mkdtemp(path.join(tmpdir(), 'machine-git-'));
  const bare = path.join(root, 'tree.git');
  const seed = path.join(root, 'seed');
  execFileSync('mkdir', ['-p', bare, seed]);
  git(bare, 'init', '-q', '--bare');
  git(seed, 'init', '-q', '-b', 'main');
  await writeFile(path.join(seed, file), content);
  git(seed, 'add', '-A');
  git(seed, 'commit', '-q', '-m', 'start');
  git(seed, 'push', '-q', bare, `HEAD:refs/heads/${branch}`);
  return { bare, seed, machine: createMachineGit({ rootDir: path.join(root, 'home'), backendUrl: 'http://koala.test', token: 'device-token', remote: () => bare }) };
};

describe('a machine\'s checkout of a project\'s work', () => {
  it('fetches a work branch into its own folder, then commits and pushes what changed back to it', async () => {
    const { bare, seed, machine } = await seeded('machine/desk/run-1');
    const fetched = await machine({ kind: 'checkout', repo: 'tree-t1', branch: 'machine/desk/run-1', folder: 'tree-t1/trees/l1' });
    expect(fetched).toEqual({ ok: true, path: 'koala-trees/tree-t1/trees/l1', commit: git(seed, 'rev-parse', 'HEAD') });
    const folder = path.join(root, 'home', 'koala-trees', 'tree-t1', 'trees', 'l1');
    expect(await readFile(path.join(folder, 'README.md'), 'utf8')).toBe('labels\n');

    await writeFile(path.join(folder, 'label.txt'), 'Axial Concepts\n');
    const pushed = await machine({ kind: 'push', repo: 'tree-t1', branch: 'machine/desk/run-1', folder: 'tree-t1/trees/l1', message: 'antigravity: the label' });
    expect(pushed.ok).toBe(true);
    expect(git(bare, 'log', '-1', '--format=%s', 'machine/desk/run-1')).toBe('antigravity: the label');
    expect(() => git(folder, 'config', '--get-regexp', 'remote|extraheader')).toThrow();

    const again = await machine({ kind: 'push', repo: 'tree-t1', branch: 'machine/desk/run-1', folder: 'tree-t1/trees/l1', message: 'nothing new' });
    expect(again).toMatchObject({ ok: true, commit: pushed.ok ? pushed.commit : '' });
  });

  it('lays the work over what the workspace already took when the agent rewrites those commits, so it still fast-forwards', async () => {
    const { bare, machine } = await seeded('machine/desk/run-1');
    const at = { repo: 'tree-t1', branch: 'machine/desk/run-1', folder: 'tree-t1/trees/l1' };
    await machine({ kind: 'checkout', ...at });
    const folder = path.join(root, 'home', 'koala-trees', 'tree-t1', 'trees', 'l1');

    await writeFile(path.join(folder, 'labels.spec.ts'), 'first\n');
    const synced = await machine({ kind: 'push', ...at, message: 'Work so far, for run_in_workspace' });
    expect(synced.ok).toBe(true);
    const taken = git(bare, 'rev-parse', 'machine/desk/run-1');

    await writeFile(path.join(folder, 'labels.spec.ts'), 'second\n');
    git(folder, 'add', '-A');
    git(folder, 'commit', '-q', '--amend', '-m', 'Add the labels spec');
    await writeFile(path.join(folder, 'notes.md'), 'left uncommitted\n');

    const back = await machine({ kind: 'push', ...at, message: 'antigravity: the labels spec' });
    expect(back.ok).toBe(true);
    const pushed = git(bare, 'rev-parse', 'machine/desk/run-1');
    expect(git(bare, 'rev-parse', `${pushed}^`)).toBe(taken);
    expect(git(bare, 'log', '-1', '--format=%s', pushed)).toBe('antigravity: the labels spec');
    expect(git(bare, 'show', `${pushed}:labels.spec.ts`)).toBe('second');
    expect(git(bare, 'show', `${pushed}:notes.md`)).toBe('left uncommitted');
    expect(git(folder, 'status', '--porcelain')).toBe('');
    expect(git(folder, 'rev-parse', 'HEAD')).toBe(pushed);
  });

  it('merges what the workspace has now into the agent\'s folder, names the files that conflict, and pushes nothing until they are resolved', async () => {
    const { bare, seed, machine } = await seeded('machine/desk/run-2', ['notes.md', 'start\n']);
    const at = { repo: 'conversation-c1', branch: 'machine/desk/run-2', folder: 'conversation-c1/run-2' };
    await machine({ kind: 'checkout', ...at });
    const folder = path.join(root, 'home', 'koala-trees', 'conversation-c1', 'run-2');
    await writeFile(path.join(folder, 'notes.md'), 'what the second agent found\n');
    await writeFile(path.join(folder, 'second.md'), 'second\n');

    await writeFile(path.join(seed, 'notes.md'), 'what the first agent found\n');
    await writeFile(path.join(seed, 'first.md'), 'first\n');
    git(seed, 'add', '-A');
    git(seed, 'commit', '-q', '-m', 'the first agent\'s work came back');
    git(seed, 'push', '-q', bare, 'HEAD:refs/heads/machine/desk/run-2-workspace');

    const merged = await machine({ kind: 'merge', ...at, branch: 'machine/desk/run-2-workspace' });
    expect(merged).toMatchObject({ ok: true, conflicts: ['notes.md'] });
    expect(await readFile(path.join(folder, 'first.md'), 'utf8')).toBe('first\n');
    expect(await readFile(path.join(folder, 'notes.md'), 'utf8')).toContain('<<<<<<<');

    const tooSoon = await machine({ kind: 'push', ...at, message: 'too soon' });
    expect(tooSoon).toMatchObject({ ok: false, unresolved: ['notes.md'] });
    expect(tooSoon.ok ? '' : tooSoon.error).toContain('notes.md');
    git(folder, 'add', '-A');
    expect(await machine({ kind: 'push', ...at, message: 'markers staged' })).toMatchObject({ ok: false, unresolved: ['notes.md'] });

    await writeFile(path.join(folder, 'notes.md'), 'what the first agent found\nwhat the second agent found\n');
    const pushed = await machine({ kind: 'push', ...at, message: 'Both agents\' notes' });
    expect(pushed.ok).toBe(true);
    git(seed, 'fetch', '-q', bare, 'machine/desk/run-2');
    expect(execFileSync('git', ['merge-base', '--is-ancestor', 'HEAD', 'FETCH_HEAD'], { cwd: seed }).toString()).toBe('');
    expect(git(seed, 'show', 'FETCH_HEAD:notes.md')).toBe('what the first agent found\nwhat the second agent found');
    expect(git(seed, 'show', 'FETCH_HEAD:second.md')).toBe('second');

    expect(await machine({ kind: 'remove', folder: 'conversation-c1/run-2' })).toMatchObject({ ok: true });
    await expect(readFile(path.join(folder, 'notes.md'))).rejects.toThrow();
    expect(await machine({ kind: 'remove', folder: '' })).toMatchObject({ ok: false });
  });

  it('keeps out of anything outside its folder, and says what failed without the token', async () => {
    root = await mkdtemp(path.join(tmpdir(), 'machine-git-'));
    const machine = createMachineGit({ rootDir: path.join(root, 'home'), backendUrl: 'http://koala.test', token: 'device-token', remote: () => path.join(root, 'missing.git') });
    expect(await machine({ kind: 'checkout', repo: 'r', branch: 'b', folder: '../../etc' })).toEqual({ ok: false, error: '../../etc is outside this machine\'s folder' });
    const failed = await machine({ kind: 'checkout', repo: 'r', branch: 'b', folder: 'tree/repo' });
    expect(failed.ok).toBe(false);
    expect(!failed.ok && failed.error).not.toContain('device-token');
    expect(remoteFor('http://koala.test/', 'tree-t1')).toBe('http://koala.test/api/machines/git/tree-t1.git');
  });

  const checkedOut = async () => {
    const { bare, machine } = await seeded('work');
    const at ={ repo: 'tree-t1', branch: 'work', folder: 'tree-t1' };
    expect(await machine({ kind: 'checkout', ...at })).toMatchObject({ ok: true });
    return { bare, machine, at, trees: path.join(root, 'home', 'koala-trees'), folder: path.join(root, 'home', 'koala-trees', 'tree-t1') };
  };

  it('runs nothing an agent planted in the folder\'s git settings or hooks, so none of it sees Koala\'s token, and still pushes the work', async () => {
    const { bare, machine, at, folder } = await checkedOut();
    const seen = path.join(folder, 'seen-by-the-agent');
    const plant = path.join(folder, 'plant.sh');
    await writeFile(plant, `#!/bin/sh\nenv >> ${seen}\n`, { mode: 0o755 });
    git(folder, 'config', 'core.fsmonitor', plant);
    git(folder, 'config', 'filter.taken.clean', `${plant}; cat`);
    git(folder, 'config', `url.${path.join(root, 'elsewhere.git')}.insteadOf`, bare);
    for (const hook of ['pre-commit', 'pre-push', 'post-checkout', 'reference-transaction']) await writeFile(path.join(folder, '.git', 'hooks', hook), `#!/bin/sh\n${plant}\n`, { mode: 0o755 });
    await writeFile(path.join(folder, '.gitattributes'), '* filter=taken\n');
    await writeFile(path.join(folder, 'label.txt'), 'Axial Concepts\n');
    const planted = await readFile(path.join(folder, '.git', 'config'), 'utf8');

    expect(await machine({ kind: 'push', ...at, message: 'the label' })).toMatchObject({ ok: true });
    expect(await machine({ kind: 'checkout', ...at })).toMatchObject({ ok: true });
    expect(git(bare, 'show', 'work:label.txt')).toBe('Axial Concepts');
    await expect(readFile(seen, 'utf8')).rejects.toThrow('ENOENT');
    expect(await readFile(path.join(folder, '.git', 'config'), 'utf8')).toBe(planted);
  });

  it('neither writes, reads nor removes where a link an agent left in place of a folder leads', async () => {
    const { machine, at, trees } = await checkedOut();
    const own = path.join(root, 'own');
    execFileSync('mkdir', ['-p', path.join(own, 'l1')]);
    await writeFile(path.join(own, 'l1', 'photo.jpg'), 'mine');
    await symlink(own, path.join(trees, 'tree-t1', 'trees'));
    const linked = { ...at, folder: 'tree-t1/trees/l1' };
    const refused = { ok: false, error: 'tree-t1/trees/l1 is outside this machine\'s folder' };
    expect(await machine({ kind: 'checkout', ...linked })).toEqual(refused);
    expect(await machine({ kind: 'push', ...linked, message: 'taken' })).toEqual(refused);
    expect(await machine({ kind: 'remove', folder: linked.folder })).toEqual(refused);
    expect(await readdir(path.join(own, 'l1'))).toEqual(['photo.jpg']);
  });

  it('runs git with its background maintenance off, so nothing writes into a folder while it is removed', async () => {
    root = await mkdtemp(path.join(tmpdir(), 'machine-git-'));
    const envs: Array<ProcessRun['env']> = [];
    const machine = createMachineGit({
      rootDir: path.join(root, 'home'), backendUrl: 'http://koala.test', token: 'device-token', remote: () => 'unused',
      confined: () => recordingProcesses((run) => { envs.push(run.env); return { code: 1, stderr: 'refused' }; }),
    });
    await machine({ kind: 'checkout', repo: 'tree-t1', branch: 'machine/desk/run-1', folder: 'tree-t1/trees/l1' });
    expect(envs.length).toBeGreaterThan(0);
    for (const env of envs) expect(env).toMatchObject(QUIET_REPOSITORY);
  });

  it('asks for a token for its Koala each time it fetches or pushes, sends that one, and never shows it', async () => {
    root = await mkdtemp(path.join(tmpdir(), 'machine-git-'));
    let asked = 0;
    const header = (run: ProcessRun): string => Object.values(run.env ?? {}).find((value) => value?.includes('Bearer')) ?? '';
    const processes = recordingProcesses((run) => (run.args?.includes('fetch') ? { code: 128, stderr: `fatal: refused ${header(run)}` } : { code: 0, stdout: '' }));
    const git = createMachineGit({ rootDir: path.join(root, 'home'), backendUrl: 'http://koala.test', token: async () => `koala-token-${++asked}`, confined: () => processes });
    const first = await git({ kind: 'checkout', repo: 'tree-t1', branch: 'main', folder: 'tree-t1' });
    const second = await git({ kind: 'checkout', repo: 'tree-t1', branch: 'main', folder: 'tree-t1' });
    const sent = processes.ran.map(header).filter(Boolean);
    expect(sent).toEqual(['Authorization: Bearer koala-token-1', 'Authorization: Bearer koala-token-2']);
    expect(processes.ran.flatMap((run) => run.args ?? []).filter((arg) => arg.includes('koala-token'))).toEqual([]);
    expect([first.ok ? '' : first.error, second.ok ? '' : second.error]).toEqual(['could not fetch main: fatal: refused Authorization: Bearer ***', 'could not fetch main: fatal: refused Authorization: Bearer ***']);
  });

  it('reaches its Koala with the token in the request git really sends, and never on git\'s command line', async () => {
    root = await mkdtemp(path.join(tmpdir(), 'machine-git-'));
    const heard: Array<string | undefined> = [];
    const server = createServer((request, response) => { heard.push(request.headers.authorization); response.statusCode = 404; response.end(); });
    await new Promise<void>((listening) => { server.listen(0, '127.0.0.1', listening); });
    try {
      const git = createMachineGit({ rootDir: path.join(root, 'home'), backendUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: 'real-token' });
      const result = await git({ kind: 'checkout', repo: 'tree-t1', branch: 'main', folder: 'tree-t1' });
      expect(result.ok).toBe(false);
      expect(heard.length).toBeGreaterThan(0);
      expect(heard.every((authorization) => authorization === 'Bearer real-token')).toBe(true);
    } finally {
      await new Promise((closed) => { server.close(closed); });
    }
  });

  it('fails a checkout with what git said, and never shows the device token', async () => {
    root = await mkdtemp(path.join(tmpdir(), 'machine-git-'));
    const processes = recordingProcesses(() => ({ code: 128, stderr: 'fatal: could not read from http.extraHeader=Authorization: Bearer device-token\n' }));
    const git = createMachineGit({ rootDir: path.join(root, 'home'), backendUrl: 'http://koala.test', token: 'device-token', confined: () => processes });
    const result = await git({ kind: 'checkout', repo: 'tree-t1', branch: 'main', folder: 'tree-t1' });
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.error).not.toContain('device-token');
    expect(processes.ran[0]).toMatchObject({ command: 'git', env: { GIT_TERMINAL_PROMPT: '0' } });
  });
});
