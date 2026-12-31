import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Followed } from '@koala/engine-core/processes';
import { freshPlaces } from './fresh-places.js';
import { here } from './processes.js';
import { sweepReport, sweepWorktrees } from './worktree-sweep.js';

const aPlace = freshPlaces('worktree-sweep-');
const HOOKS = resolve(import.meta.dirname, '..', '..', '.githooks');
const started: Followed[] = [];
afterEach(async () => {
  for (const one of started.splice(0)) {
    one.stop('SIGKILL');
    await one.exited;
  }
});

async function aRepo() {
  const place = realpathSync(aPlace());
  const repo = join(place, 'repo');
  mkdirSync(repo);
  const git = async (dir: string, ...args: string[]) => {
    const run = await here.run({ command: 'git', args: ['-C', dir, '-c', 'user.email=w@t', '-c', 'user.name=w', ...args], env: { KOALA_TIMED_LOCKS: join(place, 'locks') } });
    if (run.code !== 0) throw new Error(`git ${args.join(' ')} failed: ${run.stderr}`);
    return run.stdout.trim();
  };
  const commit = async (dir: string, path: string, text: string) => {
    writeFileSync(join(dir, path), text);
    await git(dir, 'add', '-A');
    await git(dir, 'commit', '-qm', path);
  };
  await git(repo, 'init', '-q', '-b', 'main');
  await commit(repo, '.gitignore', 'node_modules/\n.env\ndata/\n');
  const tree = async (name: string, merged: boolean) => {
    const dir = join(place, name);
    await git(repo, 'worktree', 'add', '-q', '-b', name, dir, 'main');
    if (merged) {
      await commit(dir, `${name}.txt`, name);
      await git(repo, 'merge', '-q', '--no-ff', '-m', `merge ${name}`, name);
    }
    mkdirSync(join(dir, 'node_modules'));
    writeFileSync(join(dir, 'node_modules', 'built.js'), 'x');
    return dir;
  };
  return { place, repo, git, commit, tree };
}

const branches = async (git: (dir: string, ...args: string[]) => Promise<string>, repo: string) =>
  (await git(repo, 'branch', '--format=%(refname:short)')).split('\n').sort();

describe('the worktree sweep', () => {
  it('removes only a clean worktree whose branch came into main through a merge, and deletes its branch', async () => {
    const { repo, git, commit, tree } = await aRepo();
    const done = await tree('done', true);
    const dirty = await tree('dirty', true);
    const untracked = await tree('untracked', true);
    const locked = await tree('locked', true);
    const busy = await tree('busy', true);
    const holding = await tree('holding', true);
    const fresh = await tree('fresh', false);
    const ahead = await tree('ahead', false);
    await commit(ahead, 'ahead.txt', 'mine');
    writeFileSync(join(dirty, 'dirty.txt'), 'changed');
    writeFileSync(join(untracked, 'notes.txt'), 'mine');
    writeFileSync(join(holding, '.env'), 'mine');
    mkdirSync(join(holding, 'data'));
    writeFileSync(join(holding, 'data', 'kept.db'), 'mine');
    await git(repo, 'worktree', 'lock', '--reason', 'kept by hand', locked);
    const sleeping = here.start({ command: 'sleep', args: ['infinity'], cwd: busy });
    started.push(sleeping);

    const swept = await sweepWorktrees(repo, 'main');

    expect(existsSync(done)).toBe(false);
    for (const kept of [dirty, untracked, holding, locked, busy, fresh, ahead]) expect(existsSync(kept)).toBe(true);
    expect(swept.removed.map((one) => one.path)).toEqual([done]);
    expect(swept.branches).toEqual([{ name: 'done', deleted: true }]);
    expect(await branches(git, repo)).toEqual(['ahead', 'busy', 'dirty', 'fresh', 'holding', 'locked', 'main', 'untracked']);
    expect(Object.fromEntries(swept.kept.map((one) => [one.path, one.why]))).toEqual({
      [dirty]: 'it has changes to tracked files',
      [untracked]: 'it has untracked files that are not ignored',
      [holding]: 'it holds ignored files nothing rebuilds: .env, data/',
      [locked]: 'it is locked: kept by hand',
      [busy]: `a running process is in it: ${sleeping.pid} sleep`,
      [fresh]: 'its HEAD is on main\'s own line, so it was branched from main and nothing of it was merged yet',
      [ahead]: 'its HEAD is not on main',
    });
    expect(sweepReport(swept)).toContain(`removed ${done}: merged into main and clean; branch done deleted`);
  });

  it('keeps a merged worktree whose program has a file open under it', async () => {
    const { place, repo, tree } = await aRepo();
    const open = await tree('open', true);
    const fd = openSync(join(open, 'node_modules', 'out.log'), 'w');
    const holding = here.start({ command: 'sleep', args: ['infinity'], cwd: place }, { outputFd: fd });
    closeSync(fd);
    started.push(holding);

    const swept = await sweepWorktrees(repo, 'main');

    expect(swept.kept).toEqual([{ path: open, why: `a running process is in it: ${holding.pid} sleep` }]);
    expect(existsSync(open)).toBe(true);
  });

  it('keeps the branch when git branch -d refuses it, and says why', async () => {
    const { repo, git, tree } = await aRepo();
    const done = await tree('done', true);
    await git(repo, 'checkout', '-q', '-b', 'elsewhere', 'main~1');

    const swept = await sweepWorktrees(repo, 'main');

    expect(existsSync(done)).toBe(false);
    expect(swept.branches).toEqual([{ name: 'done', deleted: false, why: expect.stringContaining('not fully merged') }]);
    expect(await branches(git, repo)).toContain('done');
  });

  it('runs after a merge into main through the post-merge hook, and not after a merge into another branch', async () => {
    const { place, repo, git, commit, tree } = await aRepo();
    const side = await tree('side', false);
    await commit(side, 'side.txt', 'side');
    const bin = join(place, 'bin');
    mkdirSync(bin);
    await commit(repo, 'Dockerfile', 'FROM scratch\n');
    await commit(repo, '.dockerignore', '*\n');
    writeFileSync(join(bin, 'docker'), `#!/bin/sh\necho "$*" >> ${join(place, 'docker-calls')}\nif [ "$1 $2 $3" = "system df -v" ]; then echo '[]'; elif [ "$1 $2" = "system df" ]; then printf 'Images\\t1GB\\t0B (0%%)\\nBuild Cache\\t2GB\\t0B\\n'; fi\n`, { mode: 0o755 });
    const merge = async (into: string) => {
      const run = await here.run({ command: 'git', args: ['-C', repo, '-c', `core.hooksPath=${HOOKS}`, '-c', 'user.email=w@t', '-c', 'user.name=w', 'merge', '--no-ff', '-m', `into ${into}`, 'side'], env: { PATH: `${bin}:${process.env.PATH ?? ''}`, KOALA_TIMED_LOCKS: join(place, 'locks') } });
      expect(run.code, run.stderr).toBe(0);
      return run.stdout + run.stderr;
    };
    await git(repo, 'checkout', '-q', '-b', 'other');
    await merge('other');
    expect(existsSync(side)).toBe(true);
    expect(existsSync(join(place, 'docker-calls'))).toBe(false);

    await git(repo, 'checkout', '-q', 'main');
    const said = await merge('main');

    expect(existsSync(side)).toBe(false);
    expect(said).toContain(`removed ${side}: merged into main and clean; branch side deleted`);
    expect(said).toContain('no image Koala built here is unused');
    expect(readFileSync(join(place, 'docker-calls'), 'utf8').split('\n').filter(Boolean)).toEqual(['ps -a -q --no-trunc', 'image ls -a -q --no-trunc', 'system df --format {{.Type}}\t{{.Size}}', 'system df -v --format {{json .Images}}']);
  });
});
