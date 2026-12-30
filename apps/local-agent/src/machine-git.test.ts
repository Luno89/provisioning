import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { recordingProcesses } from '@koala/engine-core/testing/processes';
import type { ProcessRun } from '@koala/engine-core/processes';
import type { Reach } from './confinement.js';
import { createMachineGit } from './machine-git.js';

const rootDir = realpathSync(mkdtempSync(path.join(tmpdir(), 'machine-git-unit-')));
afterAll(() => { rmSync(rootDir, { recursive: true, force: true }); });

type Answer = { code: number; stdout?: string; stderr?: string };

const said = (run: ProcessRun): string => (run.args ?? []).join(' ');

const pushing = (failing: (line: string) => Answer | undefined) => {
  const processes = recordingProcesses((run) => {
    const line = said(run);
    const failed = failing(line);
    if (failed) return failed;
    if (line.startsWith('rev-parse --verify -q')) return { code: 0, stdout: 'abc123\n' };
    if (line.startsWith('diff --cached --quiet')) return { code: 1, stdout: '' };
    return { code: 0, stdout: '' };
  });
  const reaches: Reach[] = [];
  const git = createMachineGit({ rootDir,backendUrl: 'http://koala.test', token: 'device-token', confined: (reach) => { reaches.push(reach); return processes; } });
  const pushed = () => processes.ran.some((run) => run.args?.includes('push'));
  return { push: () => git({ kind: 'push', repo: 'tree-t1', branch: 'main', folder: 'tree-t1', message: 'Work' }), pushed, reaches, processes };
};

const BROKEN: Answer = { code: 128, stderr: 'fatal: index file corrupt' };

describe('sending a machine\'s work back when git itself fails', () => {
  it('stops before the push, with what git said, when the conflicted files cannot be listed', async () => {
    const world = pushing((line) => (line === 'diff --name-only --diff-filter=U' ? BROKEN : undefined));
    expect(await world.push()).toEqual({ ok: false, error: 'could not list the files left in conflict: fatal: index file corrupt' });
    expect(world.pushed()).toBe(false);
  });

  it('stops before the push, with what git said, when the work cannot be checked for conflict markers', async () => {
    const world = pushing((line) => (line.startsWith('diff --cached --check') ? BROKEN : undefined));
    expect(await world.push()).toEqual({ ok: false, error: 'could not check the work for conflict markers: fatal: index file corrupt' });
    expect(world.pushed()).toBe(false);
  });

  it('stops before the push, with what git said, when what the workspace has cannot be read', async () => {
    const world = pushing((line) => (line.startsWith('rev-parse --verify -q') ? BROKEN : undefined));
    expect(await world.push()).toEqual({ ok: false, error: 'could not read what the workspace has: fatal: index file corrupt' });
    expect(world.pushed()).toBe(false);
  });

  it('stops before the push, with what git said, when it cannot tell whether the work was rewritten', async () => {
    const world = pushing((line) => (line.startsWith('merge-base --is-ancestor') ? BROKEN : undefined));
    expect(await world.push()).toEqual({ ok: false, error: 'could not tell whether the work was rewritten: fatal: index file corrupt' });
    expect(world.pushed()).toBe(false);
  });

  it('stops before the push, with what git said, when it cannot tell whether there is work to commit', async () => {
    const world = pushing((line) => (line.startsWith('diff --cached --quiet') ? BROKEN : undefined));
    expect(await world.push()).toEqual({ ok: false, error: 'could not tell whether there is work to commit: fatal: index file corrupt' });
    expect(world.pushed()).toBe(false);
  });

  it('names the files git finds conflict markers in, and pushes nothing', async () => {
    const world = pushing((line) => (line.startsWith('diff --cached --check') ? { code: 2, stdout: 'shop.py:3: leftover conflict marker\n' } : undefined));
    expect(await world.push()).toEqual({ ok: false, error: 'these files still hold conflict markers: shop.py', unresolved: ['shop.py'] });
    expect(world.pushed()).toBe(false);
  });

  it('names the files git left in conflict that still hold markers, not one resolved, one deleted or one that is a link, and pushes nothing', async () => {
    const folder = path.join(rootDir, 'koala-trees', 'tree-t1');
    const marked = '<<<<<<< HEAD\nmine\n=======\ntheirs\n>>>>>>> koala\n';
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, 'shop.py'), marked);
    writeFileSync(path.join(folder, 'resolved.py'), 'both\n');
    writeFileSync(path.join(rootDir, 'elsewhere.py'), marked);
    symlinkSync(path.join(rootDir, 'elsewhere.py'), path.join(folder, 'linked.py'));
    const world = pushing((line) => (line.startsWith('diff --name-only --diff-filter=U') ? { code: 0, stdout: 'shop.py\nresolved.py\ndeleted.py\nlinked.py\n' } : undefined));
    expect(await world.push()).toEqual({ ok: false, error: 'these files still have conflicts to resolve: shop.py', unresolved: ['shop.py'] });
    expect(world.pushed()).toBe(false);
  });

  it('pushes nothing when a file git left in conflict cannot be read', async () => {
    mkdirSync(path.join(rootDir, 'koala-trees', 'tree-t1', 'folder.py'), { recursive: true });
    const world = pushing((line) => (line.startsWith('diff --name-only --diff-filter=U') ? { code: 0, stdout: 'folder.py\n' } : undefined));
    expect(await world.push()).toMatchObject({ ok: false });
    expect(world.pushed()).toBe(false);
  });

  it('pushes the work when every git command answers', async () => {
    const world = pushing(() => undefined);
    expect(await world.push()).toMatchObject({ ok: true });
    expect(world.pushed()).toBe(true);
  });
});

describe('git run in a folder an agent wrote', () => {
  it('reaches only that folder, reads settings of Koala\'s own over the ones the agent could write, and runs no hook', async () => {
    const world = pushing(() => undefined);
    await world.push();
    const folder = `${rootDir}/koala-trees/tree-t1`;
    expect(world.reaches.length).toBeGreaterThan(0);
    for (const reach of world.reaches) expect(reach).toMatchObject({ workspace: folder, within: rootDir, keeps: [], hides: ['~'], over: [{ at: `${folder}/.git/config` }] });
    for (const { env, args } of world.processes.ran) {
      expect(env, args.join(' ')).toMatchObject({ GIT_DIR: `${folder}/.git`, GIT_COMMON_DIR: `${folder}/.git`, GIT_WORK_TREE: folder });
      expect(Object.entries(env ?? {}).find(([, value]) => value === 'core.hooksPath')).toBeDefined();
    }
  });
});
