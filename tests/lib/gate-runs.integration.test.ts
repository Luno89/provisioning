import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { codeCommitOf, ignoredIn, importCandidates, leaksIn, pushedGates, readRehearsedRoot, recordRehearsedRoot, writeRecord } from './gate-runs.js';
import { checkedThrough } from './gates.js';

const repos: string[] = [];
const run = (repo: string, ...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();

function commit(repo: string, file: string, content: string, message: string): string {
  mkdirSync(join(repo, file, '..'), { recursive: true });
  writeFileSync(join(repo, file), content);
  run(repo, 'add', '-A');
  run(repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', message);
  return run(repo, 'rev-parse', 'HEAD');
}

function repoWith(files: Record<string, string>, gitignore: string): string {
  const repo = mkdtempSync(join(tmpdir(), 'ignored-in-'));
  repos.push(repo);
  run(repo, 'init', '-q');
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(repo, path, '..'), { recursive: true });
    writeFileSync(join(repo, path), content);
  }
  run(repo, 'add', '-A');
  writeFileSync(join(repo, '.gitignore'), gitignore);
  run(repo, 'add', '.gitignore');
  run(repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'files committed before .gitignore listed them');
  return repo;
}

afterEach(() => {
  for (const repo of repos.splice(0)) rmSync(repo, { recursive: true, force: true });
});

describe('what a commit carries that .gitignore lists', () => {
  it('finds files committed before .gitignore listed them, and leaves out the ones it makes an exception for', () => {
    const repo = repoWith({
      'apps/backend/data/.infisical-encryption-key': 'k',
      'apps/backend/.env.example': 'PORT=3001',
      'packages/infra/.gen/providers/helm/index.ts': 'x',
      'src/index.ts': 'x',
    }, '.env.*\n!.env.example\n/apps/backend/data/.infisical-*\n.gen/\n!packages/infra/.gen/\n');
    expect(ignoredIn(repo, 'HEAD')).toEqual(['apps/backend/data/.infisical-encryption-key']);
  });

  it('finds nothing in a commit that carries nothing ignored', () => {
    const repo = repoWith({ 'src/index.ts': 'x' }, 'node_modules/\n');
    expect(ignoredIn(repo, 'HEAD')).toEqual([]);
  });
});

describe('what Gitleaks finds in the commits a push adds', () => {
  const token = () => `ghp_${randomBytes(27).toString('base64url').replace(/[-_]/g, 'x').slice(0, 36)}`;

  it('finds a token committed since what the remote has, never printing it, and nothing in the commits before', () => {
    const value = token();
    const repo = repoWith({ 'src/index.ts': 'x' }, '');
    const before = run(repo, 'rev-parse', 'HEAD');
    writeFileSync(join(repo, 'src/config.ts'), `export const githubToken = '${value}';\n`);
    run(repo, 'add', '-A');
    run(repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'a token');
    const found = leaksIn(repo, `${before}..HEAD`);
    expect(found).toMatch(/src\/config\.ts/);
    expect(found).not.toContain(value);
    expect(leaksIn(repo, `${before}~0..${before}`)).toBeUndefined();
  });
});

describe('which commit a step\'s pass belongs to', () => {

  it('is the last commit that changed code, through any number of ledger-only commits on top, and never across a code change', () => {
    const repo = mkdtempSync(join(tmpdir(), 'gate-passes-'));
    repos.push(repo);
    run(repo, 'init', '-q');
    const code = commit(repo, 'src/a.ts', 'one', 'code');
    writeRecord(repo, { commit: code, checked: [{ name: 'lint', script: 'lint', minutes: 1 }] });
    commit(repo, 'tests/last-passed.json', '{"a":1}', 'ledger');
    const top = commit(repo, 'tests/test-failures.json', '{}', 'ledger again');
    expect(codeCommitOf(repo, top)).toBe(code);
    expect(checkedThrough(pushedGates(repo, top)).map((step) => step.script)).toEqual(['lint']);
    const changed = commit(repo, 'src/a.ts', 'two', 'more code');
    expect(codeCommitOf(repo, changed)).toBe(changed);
    expect(checkedThrough(pushedGates(repo, changed))).toEqual([]);
  });
});

describe('which passes a new commit keeps', () => {
  const kept = (repo: string, at: string): string[] => checkedThrough(pushedGates(repo, at)).map((step) => step.script).sort();
  const passed = (...scripts: string[]) => scripts.map((script) => ({ name: script, script, minutes: 1 }));

  it('keeps every pass a commit does not touch: a suite\'s own file reruns only that suite and the tiers, a note nothing, a helper the suites that import it, and source everything', () => {
    const repo = mkdtempSync(join(tmpdir(), 'gate-carry-'));
    repos.push(repo);
    run(repo, 'init', '-q');
    commit(repo, 'src/a.ts', 'one', 'code');
    commit(repo, 'tests/lib/helper.ts', 'export const a = 1;', 'helper');
    commit(repo, 'tests/release-live.ts', "import { a } from './lib/helper.js';", 'rehearsal');
    const recorded = commit(repo, 'tests/restore-live.ts', "import { b } from './lib/other.js';", 'restore drill');
    writeRecord(repo, { commit: recorded, checked: passed('lint', 'test:unit', 'test:integration:coupled', 'test:coupling', 'test:release-live', 'test:restore-live') });
    const suite = commit(repo, 'tests/restore-live.ts', "import { b } from './lib/other.js'; b();", 'the drill waits');
    expect(kept(repo, suite)).toEqual(['test:integration:coupled', 'test:coupling', 'test:release-live'].sort());
    const note = commit(repo, 'docs/notes.md', 'why', 'a note');
    expect(kept(repo, note)).toEqual(['test:integration:coupled', 'test:coupling', 'test:release-live'].sort());
    const helper = commit(repo, 'tests/lib/helper.ts', 'export const a = 2;', 'the helper changes');
    expect(kept(repo, helper)).toEqual([]);
    writeRecord(repo, { commit: helper, checked: passed('lint', 'test:unit', 'test:integration:coupled', 'test:coupling', 'test:release-live', 'test:restore-live') });
    const source = commit(repo, 'src/a.ts', 'two', 'more code');
    expect(kept(repo, source)).toEqual([]);
  });

  it('follows extensionless, directory index, and .tsx relative imports when deciding which live suites a helper change touches', () => {
    expect(importCandidates('tests/model-live.ts', '../apps/frontend/src/lib/payload')).toContain('apps/frontend/src/lib/payload.ts');
    expect(importCandidates('tests/model-live.ts', './lib/dir')).toContain('tests/lib/dir/index.ts');
    const repo = mkdtempSync(join(tmpdir(), 'gate-imports-'));
    repos.push(repo);
    run(repo, 'init', '-q');
    commit(repo, 'tests/lib/dir/index.ts', "export { leaf } from './leaf';", 'index');
    commit(repo, 'tests/lib/dir/leaf.tsx', 'export const leaf = 1;', 'leaf');
    commit(repo, 'tests/release-live.ts', "import { leaf } from './lib/dir';", 'rehearsal');
    const recorded = commit(repo, 'tests/restore-live.ts', 'export const x = 1;', 'restore');
    writeRecord(repo, { commit: recorded, checked: passed('lint', 'test:unit', 'test:integration:coupled', 'test:coupling', 'test:release-live', 'test:restore-live') });
    const changed = commit(repo, 'tests/lib/dir/leaf.tsx', 'export const leaf = 2;', 'leaf changed');
    expect(kept(repo, changed)).toEqual(['test:restore-live']);
  });
});

describe('the last candidate the release rehearsal passed', () => {
  it('is kept beside the gate records, shared by every worktree, and the newest pass replaces the one before', () => {
    const repo = repoWith({ 'src/index.ts': 'x' }, '');
    const head = run(repo, 'rev-parse', 'HEAD');
    expect(readRehearsedRoot(repo)).toBeUndefined();
    recordRehearsedRoot(repo, 'c'.repeat(40), new Date('2026-12-03T10:00:00.000Z'));
    recordRehearsedRoot(repo, head, new Date('2026-12-04T10:00:00.000Z'));
    const worktree = join(repo, '..', `${repo.split('/').at(-1)}-tree`);
    repos.push(worktree);
    run(repo, 'worktree', 'add', '-q', '--detach', worktree);
    expect(readRehearsedRoot(worktree)).toEqual({ commit: head, at: '2026-12-04T10:00:00.000Z' });
  });
});
