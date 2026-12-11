import { browserTestsMissing } from './browser-tests.js';
import { describe, it, expect } from 'vitest';
import { runTaskChecks, checksFailed, checkReport } from './task-checks.js';
import { E2E_IGNORED, E2E_RUNNER_MISSING } from './e2e.js';
import { PLAYWRIGHT_REPORT } from './e2e-fixtures.js';

interface Reply { stdout?: string; stderr?: string; exitCode?: number }

const environment = (respond: (command: string) => Reply, files: Record<string, string | undefined> = {}) => {
  const ran: string[] = [];
  return {
    ran,
    exec: async (command: string) => {
      ran.push(command);
      const reply = respond(command);
      return { stdout: reply.stdout ?? '', stderr: reply.stderr ?? '', exitCode: reply.exitCode ?? 0 };
    },
    readFile: async (path: string) => files[path],
  };
};

const quiet = () => ({});

describe('a file a task says must exist', () => {
  it('passes when it is there and not empty', async () => {
    const outcomes = await runTaskChecks(environment(() => ({})), { fileExists: 'paper.md' });

    expect(outcomes).toEqual([{ check: 'paper.md exists and is not empty', passed: true, says: 'it is there' }]);
  });

  it('fails when it is missing, and quotes the path it tested', async () => {
    const world = environment((command) => (command.startsWith('test -s') ? { exitCode: 1 } : {}));

    const [outcome] = await runTaskChecks(world, { fileExists: "it's here.md" });

    expect(outcome).toMatchObject({ passed: false, says: 'it is missing or empty' });
    expect(world.ran[0]).toBe(`test -s 'it'\\''s here.md'`);
  });
});

describe('a pattern a file must match', () => {
  const files = { 'notes.md': 'first line\nsecond line\n' };

  it('matches across lines, because a check names a line not a file', async () => {
    const [outcome] = await runTaskChecks(environment(quiet, files), { contentPath: 'notes.md', contentPattern: '^second' });

    expect(outcome).toMatchObject({ passed: true, says: 'the pattern is in it' });
  });

  it('fails when the pattern is not in the file', async () => {
    const [outcome] = await runTaskChecks(environment(quiet, files), { contentPath: 'notes.md', contentPattern: 'third' });

    expect(outcome).toMatchObject({ passed: false, says: 'the pattern is not in it' });
  });

  it('fails saying the file could not be read, rather than passing quietly', async () => {
    const [outcome] = await runTaskChecks(environment(quiet, {}), { contentPath: 'gone.md', contentPattern: 'x' });

    expect(outcome).toMatchObject({ passed: false, says: 'the file could not be read' });
  });

  it('says what is wrong with a pattern that is not a regular expression', async () => {
    const [outcome] = await runTaskChecks(environment(quiet, files), { contentPath: 'notes.md', contentPattern: '[' });

    expect(outcome?.passed).toBe(false);
    expect(outcome?.says).toMatch(/not a regular expression/);
  });

  it('answers a pattern that would never come back from a backtracking engine, and refuses a lookahead, saying which patterns run', async () => {
    const started = Date.now();
    const [stuck] = await runTaskChecks(environment(quiet, { 'long.txt': `${'a'.repeat(50_000)}!` }), { contentPath: 'long.txt', contentPattern: '^(a+)+$' });
    expect(stuck?.passed).toBe(false);
    expect(Date.now() - started).toBeLessThan(5_000);

    const [ahead] = await runTaskChecks(environment(quiet, files), { contentPath: 'notes.md', contentPattern: 'second(?! line)' });
    expect(ahead?.passed).toBe(false);
    expect(ahead?.says).toMatch(/not a regular expression Koala runs \(RE2: no lookarounds or backreferences\)/);
  });
});

describe('a command a task says must hold', () => {
  it('passes when it exits clean and says everything expected', async () => {
    const world = environment(() => ({ stdout: 'hello world\n' }));

    const [outcome] = await runTaskChecks(world, { command: 'sh test.sh', expects: ['hello', 'world'] });

    expect(outcome).toMatchObject({ passed: true, check: 'sh test.sh says "hello", "world"' });
  });

  it('fails on the output it did not contain', async () => {
    const [outcome] = await runTaskChecks(environment(() => ({ stdout: 'hello world\n' })), { command: 'sh test.sh', expects: ['hello', 'goodbye'] });

    expect(outcome).toMatchObject({ passed: false, says: 'its output did not contain "goodbye"' });
  });

  it('fails on a non-zero exit, carrying what the command said', async () => {
    const [outcome] = await runTaskChecks(
      environment(() => ({ exitCode: 2, stderr: 'test.sh: not found' })),
      { command: 'sh test.sh' },
    );

    expect(outcome).toMatchObject({ passed: false, check: 'sh test.sh exits clean' });
    expect(outcome?.says).toContain('it exited 2: test.sh: not found');
  });
});

describe('an endpoint a task says must answer', () => {
  it('probes from inside the workspace and compares the status', async () => {
    const world = environment(() => ({ stdout: '200' }));

    const [outcome] = await runTaskChecks(world, { httpUrl: 'http://localhost:3000/health' });

    expect(outcome).toMatchObject({ passed: true, says: 'it answered 200' });
    expect(world.ran[0]).toContain(`curl -s -o /dev/null -w '%{http_code}'`);
    expect(world.ran[0]).toContain(`'http://localhost:3000/health'`);
  });

  it('limits only the connecting, never how long the endpoint takes to answer', async () => {
    const world = environment(() => ({ stdout: '200' }));
    await runTaskChecks(world, { httpUrl: 'http://localhost:3000/health' });
    expect(world.ran[0]).toContain('--connect-timeout 10');
    expect(world.ran[0]).not.toContain('--max-time');
  });

  it('fails on the status it answered with', async () => {
    const [outcome] = await runTaskChecks(environment(() => ({ stdout: '404' })), { httpUrl: 'http://x/health', httpStatus: 200 });

    expect(outcome).toMatchObject({ passed: false, says: 'it answered 404' });
  });

  it('says when the workspace has no curl to probe with, instead of failing the work', async () => {
    const [outcome] = await runTaskChecks(environment(() => ({ exitCode: 127 })), { httpUrl: 'http://x/health' });

    expect(outcome?.says).toContain('curl is not installed');
  });
});

describe('the report a claim carries', () => {
  it('has nothing to run for a task with no checks', async () => {
    expect(await runTaskChecks(environment(quiet), undefined)).toEqual([]);
    expect(checksFailed([])).toBe(false);
  });

  it('names each check and what it said, so a replan can see which one failed', async () => {
    const outcomes = await runTaskChecks(
      environment((command) => (command.startsWith('test -s') ? {} : { exitCode: 1, stderr: 'boom' })),
      { fileExists: 'paper.md', command: 'sh test.sh' },
    );

    expect(checksFailed(outcomes)).toBe(true);
    expect(checkReport(outcomes)).toBe(
      'passed — paper.md exists and is not empty: it is there\nFAILED — sh test.sh exits clean: it exited 1: boom',
    );
  });
});

describe('a command that fails', () => {
  it('reports the end of what it printed, not only its error stream', async () => {
    const [outcome] = await runTaskChecks(environment(() => ({
      stdout: 'Running 1 test\n  1 failed\n    e2e/probe.spec.ts › signs in\nodoo-e2e: FAILED — the browser tests did not pass (exit 1)',
      stderr: 'command terminated with exit code 1',
      exitCode: 1,
    })), { command: 'odoo-e2e koala_probe e2e', expects: ['odoo-e2e: PASSED'] });

    expect(outcome!.passed).toBe(false);
    expect(outcome!.says).toContain('odoo-e2e: FAILED — the browser tests did not pass');
    expect(outcome!.says).toContain('command terminated with exit code 1');
  });
});

describe('a failing command that drew on a terminal', () => {
  it('reports its words without the cursor codes', async () => {
    const [outcome] = await runTaskChecks(environment(() => ({ stdout: '\u001b[1A\u001b[2K  1 failed\nodoo-e2e: FAILED', exitCode: 1 })), { command: 'odoo-e2e p e2e', expects: ['odoo-e2e: PASSED'] });
    expect(outcome!.says).toBe('it exited 1:   1 failed\nodoo-e2e: FAILED'.replace(':   ', ': '));
  });
});

describe('browser tests a task carries', () => {
  const PASSING = JSON.stringify({ suites: [{ title: 'a.spec.ts', file: 'a.spec.ts', specs: [{ title: 'signs in', file: 'a.spec.ts', tests: [{ status: 'expected', results: [{ status: 'passed', duration: 900 }] }] }] }], errors: [] });

  it('serves the workspace\'s own app, and reports the run and each test', async () => {
    const world = environment(quiet, { 'e2e-results/report.json': PASSING });
    const timeouts: (number | undefined)[] = [];
    const outcomes = await runTaskChecks({ ...world, exec: (command, timeoutMs) => { timeouts.push(timeoutMs); return world.exec(command); } }, { e2e: { specs: ['e2e/a.spec.ts'] } });

    expect(world.ran[0]).toBe(`command -v koala-e2e >/dev/null || exit 69; { ${E2E_IGNORED}; } && rm -rf e2e-results && mkdir -p e2e-results && koala-e2e 'e2e/a.spec.ts'`);
    expect(timeouts).toEqual([undefined]);
    expect(outcomes).toEqual([
      { check: 'the browser tests in e2e/a.spec.ts pass against the workspace\'s own app', passed: true, says: '1 passed, 0 failed' },
      { check: 'browser test "signs in" (a.spec.ts)', passed: true, says: 'it passed' },
    ]);
  });

  it('fails the test that failed, with Playwright\'s reason', async () => {
    const outcomes = await runTaskChecks(environment(() => ({ exitCode: 1 }), { 'e2e-results/report.json': PLAYWRIGHT_REPORT }), { e2e: { specs: ['e2e'] } });

    expect(checksFailed(outcomes)).toBe(true);
    expect(outcomes[0]).toMatchObject({ passed: false, says: '1 passed, 1 failed, 1 flaky, 1 skipped' });
    expect(outcomes.find((outcome) => outcome.check.includes('sees the field'))).toEqual({
      check: 'browser test "sees the field" (probe.spec.ts)',
      passed: false,
      says: 'it failed: Error: expect(locator).toBeVisible() failed\nLocator: [name="koala_never_made"]',
    });
    expect(outcomes.find((outcome) => outcome.check.includes('saves'))).toMatchObject({ passed: true, says: 'it passed on a retry' });
  });

  it('fails with what was printed when the app never came up and no report was left', async () => {
    const outcomes = await runTaskChecks(environment(() => ({ stdout: 'koala_probe: no such module\nodoo-e2e: FAILED — koala_probe did not install', exitCode: 1 })), { e2e: { specs: ['e2e'] } });

    expect(outcomes).toEqual([{
      check: 'the browser tests in e2e pass against the workspace\'s own app',
      passed: false,
      says: 'they left no report — it exited 1: koala_probe: no such module\nodoo-e2e: FAILED — koala_probe did not install',
    }]);
  });

  it('fails a run that exited badly though no test failed', async () => {
    const outcomes = await runTaskChecks(environment(() => ({ stdout: 'worker crashed', exitCode: 1 }), { 'e2e-results/report.json': PASSING }), { e2e: { specs: ['e2e'] } });

    expect(outcomes[0]).toMatchObject({ passed: false, says: '1 passed, 0 failed, yet it exited 1: worker crashed' });
  });

  it('says a command the run could not find is a failure of the run, with what it printed, not a missing runner', async () => {
    const [outcome] = await runTaskChecks(environment(() => ({ exitCode: 127, stderr: '/usr/local/bin/koala-e2e: 18: initdb: not found' })), { e2e: { specs: ['e2e'] } });
    expect(outcome?.passed).toBe(false);
    expect(outcome?.says).toContain('initdb: not found');
    expect(outcome?.says).not.toContain(browserTestsMissing({}));
  });

  it('says so when the workspace image cannot serve its app to a browser', async () => {
    const outcomes = await runTaskChecks(environment(() => ({ exitCode: E2E_RUNNER_MISSING })), { e2e: { specs: ['e2e'] } });

    expect(outcomes).toEqual([{ check: 'the browser tests in e2e pass against the workspace\'s own app', passed: false, says: browserTestsMissing({}) }]);
  });
});
