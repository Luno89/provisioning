import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { auditsOwed, codeCommitOf, ignoredIn, leaksIn, lockfileFingerprint, pushedGates, vulnerabilityCheck, writeRecord } from './gate-runs.js';
import { readRehearsedRoot, recordRehearsedRoot } from './rehearsed-root.js';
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

describe('a test that failed twice since its last audit', () => {
  it('holds back the release and the soaked mark until its audit is committed, and never ship', () => {
    const repo = repoWith({ 'src/a.ts': 'one' }, '');
    const twice = { 'routes-live': [{ at: '2026-12-13T01:00:00.000Z' }, { at: '2026-12-14T01:00:00.000Z' }] };
    commit(repo, 'tests/test-failures.json', JSON.stringify(twice), 'failed twice');
    expect(auditsOwed(repo, 'ship')).toBeUndefined();
    expect(auditsOwed(repo, 'release')).toMatch(/^nothing is released: .*tests\/audits\/routes-live\.md/s);
    expect(auditsOwed(repo, 'soak')).toMatch(/^the commit is not marked soaked/);
    commit(repo, 'tests/audits/routes-live.md', 'the audit', 'the audit and its fix');
    expect(auditsOwed(repo, 'release')).toBeUndefined();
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

const osvVersion: string = (JSON.parse(readFileSync(new URL('../../dependencies.pins.json', import.meta.url), 'utf8')) as { components: { name: string; version: string }[] })
  .components.find((component) => component.name === 'osv-scanner')!.version;

describe('the lane read of the packages known vulnerabilities', () => {
  const toolsDirs: string[] = [];
  const savedEnv: [key: string, value: string | undefined][] = [];
  const env = (key: string, value: string) => {
    if (!savedEnv.some(([savedKey]) => savedKey === key)) savedEnv.push([key, process.env[key]]);
    process.env[key] = value;
  };
  const serve = (control: string, mode: string) => writeFileSync(control, mode);

  afterEach(() => {
    for (const [key, value] of savedEnv.splice(0)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    for (const dir of toolsDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  /** A repo whose only dependency pin is its lockfile, with a fake osv-scanner in its own CI_TOOLS that answers by a mode file: findings (a production and a dev-only vulnerability), offline (the OSV API unreachable), or boom (a real scanner failure). */
  function vulnRepo(): { repo: string; serve: (mode: 'findings' | 'offline' | 'boom') => void } {
    const repo = mkdtempSync(join(tmpdir(), 'vuln-check-'));
    repos.push(repo);
    run(repo, 'init', '-q');
    commit(repo, 'package-lock.json', '{"name":"fixture","lockfileVersion":3}', 'the lockfile');
    const tools = mkdtempSync(join(tmpdir(), 'vuln-tools-'));
    toolsDirs.push(tools);
    const control = join(tools, 'mode');
    const report = join(tools, 'report.json');
    writeFileSync(report, JSON.stringify({ results: [{ packages: [
      { package: { name: 'acme-tiny', version: '1.2.3' }, dependency_groups: [], vulnerabilities: [{ id: 'GHSA-test-test-aaaa', affected: [{ package: { name: 'acme-tiny' }, ranges: [{ events: [{ introduced: '0' }, { fixed: '1.3.0' }] }] }] }] },
      { package: { name: 'acme-dev', version: '0.0.1' }, dependency_groups: ['dev'], vulnerabilities: [{ id: 'GHSA-test-test-bbbb', affected: [{ package: { name: 'acme-dev' }, ranges: [{ events: [{ introduced: '0' }, { fixed: '9.9.9' }] }] }] }] },
    ] }] }));
    writeFileSync(join(tools, 'osv-scanner'), `#!/usr/bin/env bash
what="$(cat "$VULN_FAKE_MODE_FILE" 2>/dev/null)"
case "$what" in
  offline) printf '%s\\n' 'Error during extraction: (extracting as vulnmatch/osvdev) max retries exceeded: attempt 4: request failed: Post "https://api.osv.dev/v1/querybatch": dial tcp: lookup api.osv.dev on 10.0.0.1:53: server misbehaving' >&2; exit 2 ;;
  boom) printf '%s\\n' 'osv-scanner: unknown flag --nonsense' >&2; exit 2 ;;
  *) cat "$VULN_FAKE_REPORT"; exit 1 ;;
esac
`);
    chmodSync(join(tools, 'osv-scanner'), 0o755);
    writeFileSync(join(tools, `.osv-scanner-${osvVersion}`), '');
    env('CI_TOOLS', tools);
    env('VULN_FAKE_MODE_FILE', control);
    env('VULN_FAKE_REPORT', report);
    env('npm_config_fetch_retries', '0');
    return { repo, serve: (mode) => serve(control, mode) };
  }

  it('asks OSV what the lockfile pins and records what it was told, the dev-only package not counted', () => {
    const { repo, serve: setMode } = vulnRepo();
    setMode('findings');
    const check = vulnerabilityCheck(repo);
    if ('refused' in check) throw new Error(check.refused);
    expect(check.carriedFrom).toBeUndefined();
    expect(check.advisories.due).toEqual([{ vulnerability: { id: 'GHSA-test-test-aaaa', name: 'acme-tiny', version: '1.2.3', fixed: ['1.3.0'] }, fix: '1.3.0', publishedAt: undefined, takeOn: undefined }]);
    expect(check.advisories.waiting).toEqual([]);
    const ledger = JSON.parse(readFileSync(join(repo, 'tests/vulnerabilities.json'), 'utf8')) as { lockfile: string; commit: string; due: { vulnerability: { id: string } }[] };
    expect(ledger.lockfile).toBe(lockfileFingerprint(repo));
    expect(ledger.commit).toBe(run(repo, 'rev-parse', 'HEAD'));
    expect(ledger.due.map((judged) => judged.vulnerability.id)).toEqual(['GHSA-test-test-aaaa']);
  });

  it('with no network, carries the recorded read when the lockfile is byte-for-byte the one it was read on, and leaves the record alone', () => {
    const { repo, serve: setMode } = vulnRepo();
    const first = run(repo, 'rev-parse', 'HEAD');
    setMode('findings');
    vulnerabilityCheck(repo);
    const before = readFileSync(join(repo, 'tests/vulnerabilities.json'), 'utf8');
    setMode('offline');
    const check = vulnerabilityCheck(repo);
    if ('refused' in check) throw new Error(check.refused);
    expect(check.carriedFrom).toMatchObject({ commit: first });
    expect(check.advisories.due.map((judged) => judged.vulnerability.id)).toEqual(['GHSA-test-test-aaaa']);
    expect(readFileSync(join(repo, 'tests/vulnerabilities.json'), 'utf8')).toBe(before);
  });

  it('with no network and a lockfile that changed since the last read, refuses to guess', () => {
    const { repo, serve: setMode } = vulnRepo();
    setMode('findings');
    vulnerabilityCheck(repo);
    writeFileSync(join(repo, 'package-lock.json'), '{"name":"fixture","lockfileVersion":3,"changed":true}');
    setMode('offline');
    const check = vulnerabilityCheck(repo);
    if (!('refused' in check)) throw new Error('it carried what a changed lockfile refused');
    expect(check.refused).toMatch(/changed since the last vulnerability check/);
  });

  it('with no network and nothing recorded, says to run ship once from a machine with internet', () => {
    const { repo, serve: setMode } = vulnRepo();
    setMode('offline');
    const check = vulnerabilityCheck(repo);
    if (!('refused' in check)) throw new Error('it answered what it had never been told');
    expect(check.refused).toMatch(/no recorded check to carry/);
  });

  it('a scanner that fails for a reason other than the network still fails', () => {
    const { repo, serve: setMode } = vulnRepo();
    setMode('boom');
    expect(() => vulnerabilityCheck(repo)).toThrow(/unknown flag --nonsense/);
  });
});
