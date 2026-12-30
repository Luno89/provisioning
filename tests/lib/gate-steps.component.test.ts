import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { slowUnder } from './at-once.js';
import { commitLedger, runSteps } from './gate-runs.js';
import { ledgerMessage, RUN_LOG_FILES, SHIP_LEDGER_FILES, type GateStep, type StepFailed, type StepPassed } from './gates.js';

const repos: string[] = [];
const git = (repo: string, ...args: string[]): string => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();

function repoWith(scripts: Record<string, string>, files: Record<string, string>): { repo: string; commit: string } {
  const repo = mkdtempSync(join(tmpdir(), 'gate-steps-'));
  repos.push(repo);
  git(repo, 'init', '-q');
  const all = { ...files, 'package.json': JSON.stringify({ name: 'fixture', private: true, scripts }), '.gitignore': 'tests/.gate-logs/\n' };
  for (const [path, content] of Object.entries(all)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), content);
  }
  git(repo, 'add', '-A');
  git(repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'the commit the steps run on');
  return { repo, commit: git(repo, 'rev-parse', 'HEAD') };
}

function ran(repo: string, commit: string, steps: GateStep[], stopAtFirst = false): { said: string[]; passed: StepPassed[]; failed: StepFailed[]; logs: string } {
  const said: string[] = [];
  const passed: StepPassed[] = [];
  const failed: StepFailed[] = [];
  const logs = join(repo, 'tests', '.gate-logs', 'run');
  const log = vi.spyOn(console, 'log').mockImplementation((line: string) => { said.push(String(line)); });
  try {
    runSteps(repo, commit, steps, {}, { room: () => undefined, logs, stopAtFirst, onPass: (one) => { passed.push(one); }, onFail: (one) => { failed.push(one); } });
  } finally {
    log.mockRestore();
  }
  return { said, passed, failed, logs };
}

afterEach(() => {
  for (const repo of repos.splice(0)) rmSync(repo, { recursive: true, force: true });
});

const QUIET = [
  'console.error("Warning: An update to Chat inside a test was not wrapped in act(...).");',
  'console.error("Not implemented: Window\'s scrollTo() method");',
  'console.log(" ✓ |unit| src/a.test.ts (3 tests) 12ms");',
].join('\n');

const TYPES = 'console.log("checking types");\nconsole.error("src/a.ts(3,7): error TS2322: Type \'string\' is not assignable to type \'number\'.");\nprocess.exit(1);\n';

const NAMED = [
  'import { mkdirSync, writeFileSync } from "node:fs";',
  'import { dirname } from "node:path";',
  'for (let line = 0; line < 400; line += 1) console.log(` ✓ |unit| src/passing-${line}.test.ts (1 test) 2ms`);',
  'mkdirSync(dirname(process.env.KOALA_GATE_FAILURES), { recursive: true });',
  'writeFileSync(process.env.KOALA_GATE_FAILURES, JSON.stringify({ "src/c.test.ts": [{ at: "2026-12-28T10:00:00.000Z", why: "holds: expected 1 to be 2" }] }));',
  'process.exit(1);',
].join('\n');

describe('what a gate step says while it runs', () => {
  it('is kept whole in the step\'s own log, and the console keeps the step lines and where that log is', () => {
    const { repo, commit } = repoWith({ 'test:quiet': 'node quiet.mjs' }, { 'quiet.mjs': QUIET });
    const { said, passed, logs } = ran(repo, commit, [{ name: 'a step whose tests pass', script: 'test:quiet' }]);
    const log = join(logs, 'quiet.log');
    expect(passed.map((one) => one.script)).toEqual(['test:quiet']);
    const kept = readFileSync(log, 'utf8');
    expect(kept).toContain('was not wrapped in act');
    expect(kept).toContain('scrollTo() method');
    expect(kept).toContain('✓ |unit| src/a.test.ts (3 tests) 12ms');
    expect(said).toContain(`\n━━ 1/1 a step whose tests pass (npm run test:quiet); what it says is kept in ${log}`);
    expect(said.some((line) => line.startsWith('━━ ✓ a step whose tests pass in '))).toBe(true);
    expect(said.join('\n')).not.toMatch(/wrapped in act|scrollTo|✓ \|unit\|/);
  });

  it('is said on the console when the step fails naming no test: its last lines, and where the rest is', () => {
    const { repo, commit } = repoWith({ typecheck: 'node types.mjs' }, { 'types.mjs': TYPES });
    const { said, failed, logs } = ran(repo, commit, [{ name: 'typecheck', script: 'typecheck' }]);
    const log = join(logs, 'typecheck.log');
    expect(failed).toMatchObject([{ script: 'typecheck', log }]);
    expect(said.join('\n')).toContain('src/a.ts(3,7): error TS2322: Type \'string\' is not assignable to type \'number\'.');
    expect(said.join('\n')).toContain(`all it said: ${log}`);
    expect(readFileSync(log, 'utf8')).toContain('checking types');
  });

  it('is only the tests that failed, with why, when the step names them, never the lines of the ones that passed', () => {
    const { repo, commit } = repoWith({ 'test:named': 'node named.mjs' }, { 'named.mjs': NAMED, 'tests/test-failures.json': '{}\n' });
    const { said, failed, logs } = ran(repo, commit, [{ name: 'a tier with one failing test', script: 'test:named' }]);
    expect(failed).toMatchObject([{ script: 'test:named', why: ['src/c.test.ts: holds: expected 1 to be 2'], files: ['src/c.test.ts'] }]);
    expect(said.join('\n')).toContain('src/c.test.ts: holds: expected 1 to be 2');
    expect(said.join('\n')).not.toContain('passing-');
    expect(readFileSync(join(logs, 'named.log'), 'utf8').split('\n').filter((line) => line.includes('passing-'))).toHaveLength(400);
  });
});

describe('the step a gate is running', () => {
  it('is told before it starts and once it ended, passed or failed', () => {
    const { repo, commit } = repoWith({ 'test:quiet': 'node quiet.mjs', typecheck: 'node types.mjs' }, { 'quiet.mjs': QUIET, 'types.mjs': TYPES });
    const told: (readonly string[])[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      runSteps(repo, commit, [{ name: 'quiet', script: 'test:quiet' }, { name: 'typecheck', script: 'typecheck' }], {}, { room: () => undefined, logs: join(repo, 'tests', '.gate-logs', 'run'), onRunning: (scripts) => { told.push(scripts); } });
    } finally {
      log.mockRestore();
    }
    expect(told).toEqual([['test:quiet'], [], ['typecheck'], []]);
  });
});

describe('what a gate gives the runs its step starts', () => {
  const TELLS = 'import { appendFileSync, writeFileSync } from \'node:fs\';\nwriteFileSync(process.env.RAN_MARK, JSON.stringify({ branch: process.env.KOALA_GATE_BRANCH, commit: process.env.KOALA_GATE_COMMIT, stops: process.env.KOALA_STOP_AT_FIRST }));\nappendFileSync(process.env.KOALA_SAID_AT_ONCE, JSON.stringify({ slow: \'a.test.ts took 64.7 min, usually 66 s\', lines: [\'slow\'] }) + \'\\n\');\nprocess.exit(1);\n';

  afterEach(() => { vi.unstubAllEnvs(); });

  it('is where a failure is recorded as being, whether to stop at the first, and the file that keeps what is said at once, and it starts no later step once it stops', () => {
    const { repo, commit } = repoWith({ 'test:tells': 'node tells.mjs', lint: 'node --version' }, { 'tells.mjs': TELLS });
    git(repo, 'branch', '-m', 'main');
    const place = mkdtempSync(join(tmpdir(), 'gate-tells-'));
    repos.push(place);
    vi.stubEnv('RAN_MARK', join(place, 'mark'));
    const steps = [{ name: 'a step that fails', script: 'test:tells' }, { name: 'lint', script: 'lint' }];
    const { failed, passed, logs } = ran(repo, commit, steps, true);
    expect(JSON.parse(readFileSync(join(place, 'mark'), 'utf8'))).toEqual({ branch: 'main', commit, stops: '1' });
    expect([failed.map((one) => one.script), passed]).toEqual([['test:tells'], []]);
    expect(slowUnder(logs)).toEqual(['a.test.ts took 64.7 min, usually 66 s']);
    ran(repo, commit, steps);
    expect(JSON.parse(readFileSync(join(place, 'mark'), 'utf8'))).toEqual({ branch: 'main', commit });
  });
});

describe('a file that changes in the checkout while a gate\'s steps run', () => {
  const SETTINGS = 'import { writeFileSync } from \'node:fs\';\nwriteFileSync(\'.claude/settings.json\', \'{ "changed": true }\\n\');\nconsole.log(\'the live suite ran\');\n';
  const SOURCE = 'import { writeFileSync } from \'node:fs\';\nwriteFileSync(\'src/a.ts\', \'export const a = 2;\\n\');\n';
  const RAN = 'import { writeFileSync } from \'node:fs\';\nwriteFileSync(process.env.RAN_MARK, \'ran\');\n';
  const FILES = { '.claude/settings.json': '{}\n', 'src/a.ts': 'export const a = 1;\n', 'settings.mjs': SETTINGS, 'source.mjs': SOURCE, 'ran.mjs': RAN };
  const live = { name: 'the v1 flows, live', script: 'test:v1-live' };
  const unit = { name: 'unit', script: 'test:unit' };

  afterEach(() => { vi.unstubAllEnvs(); });

  it('leaves a live suite that does not read it passed, and books the unit tier that does as failed, naming the file, without running it and without ending the run', () => {
    const { repo, commit } = repoWith({ 'test:v1-live': 'node settings.mjs', 'test:unit': 'node ran.mjs', lint: 'node --version' }, FILES);
    const mark = join(mkdtempSync(join(tmpdir(), 'gate-ran-')), 'ran');
    repos.push(dirname(mark));
    vi.stubEnv('RAN_MARK', mark);
    const { said, passed, failed } = ran(repo, commit, [live, unit, { name: 'lint', script: 'lint' }]);
    expect(passed.map((one) => one.script)).toEqual(['test:v1-live', 'lint']);
    expect(failed).toMatchObject([{ script: 'test:unit', why: ['not run: .claude/settings.json is not as this commit has it, and unit reads it, so a run would not test this commit; it runs once the checkout is back'] }]);
    expect(existsSync(mark)).toBe(false);
    expect(said.join('\n')).toContain('━━ ✗ unit: not run: .claude/settings.json is not as this commit has it');
  });

  it('books the step that was running and reads it as failed, though it ended well, and every later step that reads it', () => {
    const { repo, commit } = repoWith({ 'test:v1-live': 'node source.mjs', 'test:unit': 'node ran.mjs' }, FILES);
    const mark = join(mkdtempSync(join(tmpdir(), 'gate-ran-')), 'ran');
    repos.push(dirname(mark));
    vi.stubEnv('RAN_MARK', mark);
    const { passed, failed } = ran(repo, commit, [live, unit]);
    expect(passed).toEqual([]);
    expect(failed.map((one) => [one.script, one.why])).toEqual([
      ['test:v1-live', ['src/a.ts changed in the checkout while the v1 flows, live ran, and v1-live reads it, so what it tested is not this commit; it runs again once the checkout is back']],
      ['test:unit', ['not run: src/a.ts is not as this commit has it, and unit reads it, so a run would not test this commit; it runs once the checkout is back']],
    ]);
    expect(existsSync(mark)).toBe(false);
  });

  it('still ends the run when the checkout moves to another commit, which no step can be held to', () => {
    const MOVE = 'import { execFileSync } from \'node:child_process\';\nexecFileSync(\'git\', [\'-c\', \'user.email=t@t\', \'-c\', \'user.name=t\', \'commit\', \'-q\', \'--allow-empty\', \'-m\', \'another\']);\n';
    const { repo, commit } = repoWith({ 'test:v1-live': 'node move.mjs' }, { ...FILES, 'move.mjs': MOVE });
    expect(() => ran(repo, commit, [live])).toThrow(/^the checkout moved from [0-9a-f]{12} to [0-9a-f]{12} while the v1 flows, live ran, so what it tested is not this commit; run it again once the checkout is back$/);
  });
});

describe('the ledger a gate commits at its end', () => {
  const LEDGER = { 'tests/last-passed.json': '{}\n', 'tests/LAST-PASSED.md': 'none\n', 'tests/test-failures.json': '{}\n', 'tests/coupling/untested.json': '{\n "a.ts#save": 3\n}\n', 'tests/copies/baseline.json': '{}\n', 'tests/vulnerabilities.json': '{}\n' };
  const wrote = (repo: string, files: readonly string[]): void => { for (const path of files) writeFileSync(join(repo, path), 'what this run found\n'); };
  const committed = (repo: string): string[] => git(repo, 'show', '--name-only', '--format=', 'HEAD').split('\n').sort();
  const asSomeone = (): void => { vi.stubEnv('GIT_AUTHOR_NAME', 't'); vi.stubEnv('GIT_AUTHOR_EMAIL', 't@t'); vi.stubEnv('GIT_COMMITTER_NAME', 't'); vi.stubEnv('GIT_COMMITTER_EMAIL', 't@t'); };

  afterEach(() => { vi.unstubAllEnvs(); });

  it('is the soak\'s own run log and nothing else: the untested list a person pruned meanwhile stays out of the commit', () => {
    asSomeone();
    const { repo } = repoWith({}, LEDGER);
    wrote(repo, Object.keys(LEDGER));
    expect(commitLedger(repo, ledgerMessage('0123456789abcdef', 'soak', ['test:v1-live']), RUN_LOG_FILES)).toBe(true);
    expect(git(repo, 'log', '-1', '--format=%s')).toBe('The live ledger records 0123456789ab failing v1-live in the soak');
    expect(committed(repo)).toEqual(['tests/LAST-PASSED.md', 'tests/last-passed.json', 'tests/test-failures.json']);
    expect(git(repo, 'status', '--porcelain')).toBe('M tests/copies/baseline.json\n M tests/coupling/untested.json\n M tests/vulnerabilities.json');
  });

  it('never carries the untested list from ship either, which commits the rest of what its steps keep', () => {
    asSomeone();
    const { repo } = repoWith({}, LEDGER);
    wrote(repo, Object.keys(LEDGER));
    expect(commitLedger(repo, ledgerMessage('0123456789abcdef', 'ship', []), SHIP_LEDGER_FILES)).toBe(true);
    expect(git(repo, 'log', '-1', '--format=%s')).toBe('The live ledger records 0123456789ab passing ship');
    expect(committed(repo)).toEqual(['tests/LAST-PASSED.md', 'tests/copies/baseline.json', 'tests/last-passed.json', 'tests/test-failures.json', 'tests/vulnerabilities.json']);
    expect(git(repo, 'status', '--porcelain')).toBe('M tests/coupling/untested.json');
  });

  it('is no commit when the run changed none of it', () => {
    asSomeone();
    const { repo, commit } = repoWith({}, LEDGER);
    wrote(repo, ['tests/coupling/untested.json']);
    expect(commitLedger(repo, ledgerMessage(commit, 'soak', []), RUN_LOG_FILES)).toBe(false);
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(commit);
  });
});
