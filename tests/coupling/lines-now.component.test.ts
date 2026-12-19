import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { freshPlaces } from '../lib/fresh-places.js';
import { fileHashes, historyIn, linesNowIn } from './impact.js';
import { blobHash } from './proofs.js';

const aPlace = freshPlaces('lines-now-');
const AUTHOR = { GIT_AUTHOR_NAME: 'g', GIT_AUTHOR_EMAIL: 'g@t', GIT_COMMITTER_NAME: 'g', GIT_COMMITTER_EMAIL: 'g@t' };

function committedWith(text: string): string {
  const repo = aPlace();
  writeFileSync(join(repo, 'w.ts'), text);
  for (const args of [['init', '-q'], ['add', 'w.ts'], ['commit', '-qm', 'first']]) execFileSync('git', args, { cwd: repo, env: { ...process.env, ...AUTHOR } });
  return repo;
}

describe('where a line of the content a proof ran is in the file as it is now', () => {
  it('follows a line across the edit from a committed content to the checkout\'s own, and names a changed line as gone', () => {
    const before = 'export const a = 1;\nexport function save() {\n  return 1;\n}\n';
    const repo = committedWith(before);
    writeFileSync(join(repo, 'w.ts'), 'export const a = 2;\nexport const added = 0;\nexport function save() {\n  return 1;\n}\n');
    const now = fileHashes(repo, ['w.ts']);

    const across = linesNowIn(repo)('w.ts', blobHash(before), now['w.ts']!);

    expect([1, 2, 3, 4].map((line) => across?.(line))).toEqual([undefined, 3, 4, 5]);
  });

  it('knows nothing of a content git never kept, so nothing moved is credited', () => {
    const repo = committedWith('export const a = 1;\n');
    const now = fileHashes(repo, ['w.ts']);

    expect(linesNowIn(repo)('w.ts', blobHash('never kept\n'), now['w.ts']!)).toBeUndefined();
  });
});

describe('the contents a checkout\'s history held', () => {
  it('names every content a commit of the checkout gave a file, and not one only another branch or the checkout\'s own edit has', () => {
    const git = (repo: string, ...args: string[]) => execFileSync('git', args, { cwd: repo, env: { ...process.env, ...AUTHOR } });
    const repo = committedWith('first\n');
    writeFileSync(join(repo, 'w.ts'), 'second\n');
    git(repo, 'commit', '-qam', 'second');
    git(repo, 'checkout', '-qb', 'elsewhere');
    writeFileSync(join(repo, 'w.ts'), 'on another branch\n');
    git(repo, 'commit', '-qam', 'elsewhere');
    git(repo, 'checkout', '-q', '-');
    writeFileSync(join(repo, 'w.ts'), 'edited, not committed\n');

    const held = historyIn(repo, ['w.ts']);

    expect(['first\n', 'second\n', 'on another branch\n', 'edited, not committed\n'].map((text) => held('w.ts', blobHash(text)))).toEqual([true, true, false, false]);
    expect(held('other.ts', blobHash('first\n'))).toBe(false);
  });
});
