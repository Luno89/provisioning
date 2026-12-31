import { mkdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { freshPlaces } from '../lib/fresh-places.js';
import { commitIn, gitIn, smallRepo, writeIn } from '../lib/small-repo.js';
import { changeBetween, changeSince } from './impact.js';

const aPlace = freshPlaces('change-since-');

describe('the change a checkout holds since a ref', () => {
  it('is what its branch committed, what is not committed and what git does not know yet, from where the branch left the ref, with a moved file as new and what is gone named', () => {
    const { repo, first } = smallRepo(aPlace(), { 'a.ts': 'one\ntwo\n', 'moved.test.ts': 'moved\n', 'gone.ts': 'gone\n', 'theirs.ts': 'x\n' });
    gitIn(repo, 'checkout', '-q', '-b', 'work');
    commitIn(repo, { 'a.ts': 'one\nchanged\n' });
    gitIn(repo, 'checkout', '-q', 'main');
    commitIn(repo, { 'theirs.ts': 'y\n' });
    gitIn(repo, 'checkout', '-q', 'work');
    mkdirSync(join(repo, 'b'));
    renameSync(join(repo, 'moved.test.ts'), join(repo, 'b', 'moved.test.ts'));
    gitIn(repo, 'add', '-A');
    rmSync(join(repo, 'gone.ts'));
    writeIn(repo, 'new.ts', 'new\n');
    expect(changeSince(repo, 'main')).toEqual({
      base: first,
      change: { whole: ['b/moved.test.ts', 'new.ts'], lines: { 'a.ts': [[2, 2]] }, removedAfter: {}, gone: ['gone.ts', 'moved.test.ts'] },
    });
  });

  it('names what is gone and what moved between two commits, and which scripts a package.json changed when it changed nothing else', () => {
    const manifest = (scripts: object, more: object = {}): string => `${JSON.stringify({ name: 'a', scripts, ...more }, null, 2)}\n`;
    const { repo, first } = smallRepo(aPlace(), { 'package.json': manifest({ build: 'one', dev: 'two' }), 'apps/a/package.json': manifest({ build: 'one' }), 'old.ts': 'old\n', 'gone.ts': 'gone\n' });
    renameSync(join(repo, 'old.ts'), join(repo, 'moved.ts'));
    rmSync(join(repo, 'gone.ts'));
    const second = commitIn(repo, { 'package.json': manifest({ build: 'three', dev: 'two' }), 'apps/a/package.json': manifest({ build: 'two' }, { dependencies: { x: '1' } }) });
    expect(changeBetween(repo, first, second)).toMatchObject({ whole: ['moved.ts'], gone: ['gone.ts', 'old.ts'], scripts: { 'package.json': ['build'] } });
    expect(changeBetween(repo, first, second).scripts).not.toHaveProperty(['apps/a/package.json']);
    expect(changeSince(repo, first).change).toEqual(changeBetween(repo, first, second));
  });
});
