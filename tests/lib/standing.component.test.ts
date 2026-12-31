import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { freshPlaces } from './fresh-places.js';
import { writeRecord } from './gate-records.js';
import { codeNow, keepPassed, passedDir } from './passed-on.js';
import { commitIn, gitIn as git, smallRepo, writeIn as write } from './small-repo.js';
import { changedSinceLongRun, smallChecksOwed, standingIn } from './standing.js';

const aPlace = freshPlaces('standing-');

const A = 'apps/backend/src/a.test.ts';
const B = 'apps/backend/src/b.test.ts';
const GATHER = { name: 'gather', script: 'test:integration:coupled', at: '2026-12-30T00:00:00.000Z' };

function aRepo(): { repo: string; first: string; commit: (files: Record<string, string>) => string } {
  const { repo, first } = smallRepo(aPlace(), { [A]: 'a\n', [B]: 'b\n', 'apps/backend/src/a.ts': 'a\n', 'apps/backend/src/b.ts': 'b\n', 'tests/test-failures.json': '{}\n' });
  return { repo, first, commit: (files) => commitIn(repo, files) };
}

describe('the small checks a checkout still owes before a long run', () => {
  it('are none when nothing failed and nothing changed, nor on a repository no long run has recorded', () => {
    const { repo, first, commit } = aRepo();
    expect(smallChecksOwed(repo)).toEqual({ branch: 'main', failed: [], changed: [], since: undefined });
    writeRecord(repo, { commit: first, checked: [{ ...GATHER, minutes: 90 }] });
    expect(smallChecksOwed(repo)).toEqual({ branch: 'main', failed: [], changed: [], since: first });
    commit({ 'docs/a.md': 'words\n' });
    expect(smallChecksOwed(repo)).toEqual({ branch: 'main', failed: [], changed: [], since: first });
  });

  it('are what failed on this branch and what changed since the last long run, until each has passed on this very code', () => {
    const { repo, first, commit } = aRepo();
    writeRecord(repo, { commit: first, failed: [{ ...GATHER, why: [`${A}: broke`], files: [A] }] });
    write(repo, 'tests/test-failures.json', JSON.stringify({ [A]: [{ at: '2026-12-30T00:00:00.000Z', why: 'broke', branch: 'main', commit: first }] }));
    commit({ 'apps/backend/src/b.ts': 'changed\n' });
    expect(changedSinceLongRun(repo)).toEqual({ since: first, files: ['apps/backend/src/b.ts', 'tests/test-failures.json'] });
    const owed = smallChecksOwed(repo);
    expect(owed.failed.map((one) => one.file)).toEqual([A]);
    expect(owed.changed).toEqual([B]);

    keepPassed(passedDir(repo), codeNow(repo), [A, B], '2026-12-30T01:00:00.000Z');
    expect(smallChecksOwed(repo)).toMatchObject({ failed: [], changed: [] });
    expect(standingIn(repo)).toMatchObject({ branch: 'main', open: [{ file: A }], owed: [] });

    commit({ 'apps/backend/src/a.ts': 'fixed again\n' });
    expect(smallChecksOwed(repo)).toMatchObject({ failed: [{ file: A }], changed: [A, B] });
  });

  it('are read from the main checkout\'s ledger in a worktree, for the worktree\'s own branch', () => {
    const { repo, first } = aRepo();
    const worktree = join(aPlace(), 'fix');
    git(repo, 'worktree', 'add', '-q', worktree, '-b', 'fix/it');
    write(repo, 'tests/test-failures.json', JSON.stringify({
      [A]: [{ at: '2026-12-30T00:00:00.000Z', branch: 'main', commit: first }],
      [B]: [{ at: '2026-12-30T00:00:00.000Z', branch: 'fix/it', commit: first }],
    }));
    expect(standingIn(worktree)).toMatchObject({ branch: 'fix/it', owed: [{ file: B }] });
    expect(standingIn(repo)).toMatchObject({ branch: 'main', owed: [{ file: A }] });
  });
});
