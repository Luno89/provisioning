import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { freshPlaces } from './fresh-places.js';
import { codeNow, KEPT_CODES, keepPassed, passedOn } from './passed-on.js';
import { gitIn as git, smallRepo, writeIn as write } from './small-repo.js';

const aPlace = freshPlaces('passed-on-');
const aRepo = (): string => smallRepo(aPlace(), { 'src/a.ts': 'one\n', 'src/b.ts': 'two\n', 'tests/test-failures.json': '{}\n' }).repo;

describe('the code a checkout holds', () => {
  it('is the same before and after its change is committed, so a test run before the commit counts after it', () => {
    const repo = aRepo();
    const before = codeNow(repo);
    write(repo, 'src/a.ts', 'changed\n');
    write(repo, 'src/new file.ts', 'new\n');
    const changed = codeNow(repo);
    expect(changed).not.toBe(before);
    git(repo, 'add', '-A');
    expect(codeNow(repo)).toBe(changed);
    git(repo, 'commit', '-qm', 'change');
    expect(codeNow(repo)).toBe(changed);
  });

  it('is another once a file is removed or made to run, and the same when only the ledger of runs moved', () => {
    const repo = aRepo();
    const before = codeNow(repo);
    write(repo, 'tests/test-failures.json', '{"a":[]}\n');
    expect(codeNow(repo)).toBe(before);
    git(repo, 'commit', '-qam', 'ledger');
    expect(codeNow(repo)).toBe(before);
    execFileSync('chmod', ['+x', join(repo, 'src/a.ts')]);
    const runs = codeNow(repo);
    expect(runs).not.toBe(before);
    git(repo, 'commit', '-qam', 'runs');
    expect(codeNow(repo)).toBe(runs);
    git(repo, 'rm', '-q', 'src/b.ts');
    expect(codeNow(repo)).not.toBe(runs);
  });
});

describe('the test files that passed on some code', () => {
  it('are kept under that code with when each last passed, and no other code has them', () => {
    const dir = join(aPlace(), 'passed');
    keepPassed(dir, 'code1', ['a.test.ts', 'b.test.ts'], 't1');
    keepPassed(dir, 'code1', ['a.test.ts'], 't2');
    expect([...passedOn(dir, 'code1')]).toEqual([['a.test.ts', 't2'], ['b.test.ts', 't1']]);
    expect(passedOn(dir, 'code2').size).toBe(0);
  });

  it('are kept for the latest codes only', () => {
    const dir = join(aPlace(), 'passed');
    for (let n = 0; n < KEPT_CODES + 3; n += 1) keepPassed(dir, `code${n}`, ['a.test.ts'], 't');
    expect(readdirSync(dir)).toHaveLength(KEPT_CODES);
    expect(passedOn(dir, `code${KEPT_CODES + 2}`).size).toBe(1);
  });
});
