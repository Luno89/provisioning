import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { freshPlaces } from '../lib/fresh-places.js';
import { holdLiveRun } from './live-hold.js';
import { TIMED_LOCKS } from './timed-lock.js';

const CHECKOUT = resolve(import.meta.dirname, '..', '..');
const aPlace = freshPlaces('live-hold-');

function aRepo(locks: string) {
  const dir = aPlace();
  const hooks = join(dir, '.hooks');
  mkdirSync(hooks);
  copyFileSync(join(CHECKOUT, '.githooks', 'reference-transaction'), join(hooks, 'reference-transaction'));
  const env = { ...process.env, [TIMED_LOCKS]: locks, GIT_AUTHOR_NAME: 'live', GIT_AUTHOR_EMAIL: 'live@test', GIT_COMMITTER_NAME: 'live', GIT_COMMITTER_EMAIL: 'live@test' };
  const git = (...args: string[]) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', env });
  execFileSync('git', ['-C', dir, 'init', '-q', '-b', 'main'], { env });
  execFileSync('git', ['-C', dir, 'config', 'core.hooksPath', hooks], { env });
  writeFileSync(join(dir, 'a.txt'), 'one\n');
  git('add', '-A');
  expect(git('commit', '-q', '-m', 'start').status).toBe(0);
  const commit = (branch: string, text: string) => {
    git('checkout', '-q', branch);
    writeFileSync(join(dir, 'a.txt'), text);
    git('add', '-A');
    return git('commit', '-q', '-m', text);
  };
  return { git, commit };
}

describe('main while a live suite runs against the dev stack', () => {
  it('moves freely while no live suite runs', () => {
    const { commit } = aRepo(aPlace());
    expect(commit('main', 'two\n').status).toBe(0);
  });

  it('refuses to move while one runs, saying why, yet lets other branches move', async () => {
    const locks = aPlace();
    const { git, commit } = aRepo(locks);
    git('branch', 'side');
    const release = await holdLiveRun({ [TIMED_LOCKS]: locks });
    try {
      const refused = commit('main', 'two\n');
      expect(refused.status).not.toBe(0);
      expect(refused.stderr).toContain('main does not move while a live suite runs against the dev stack');
      expect(git('log', '--format=%s', '-1', 'main').stdout.trim()).toBe('start');
      expect(commit('side', 'three\n').status).toBe(0);
      expect(git('checkout', '-q', 'main').status).toBe(0);
      const fastForward = git('merge', '--ff-only', '-q', 'side');
      expect(fastForward.status).not.toBe(0);
      expect(fastForward.stderr).toContain('main does not move while a live suite runs');
    } finally {
      await release();
    }
  });

  it('lets two live suites run side by side, and main move once both have ended', async () => {
    const locks = aPlace();
    const { git, commit } = aRepo(locks);
    const first = await holdLiveRun({ [TIMED_LOCKS]: locks });
    const second = await holdLiveRun({ [TIMED_LOCKS]: locks });
    await first();
    expect(commit('main', 'two\n').status).not.toBe(0);
    await second();
    git('reset', '-q', '--hard');
    expect(commit('main', 'two\n').status).toBe(0);
  });
});
