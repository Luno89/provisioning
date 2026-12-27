import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { thisProcess } from '@koala/environments/run';
import { TIMED_LOCKS } from '../tiers/timed-lock.js';
import { hookAnswer, startRefactor } from './tdd-gate-hook.js';

const REPO = resolve(import.meta.dirname, '..', '..');
const SCRATCH = join(REPO, 'node_modules', '.cache');

const worlds: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); for (const dir of worlds.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function aRepo(): { dir: string; git: (...args: string[]) => string; write: (path: string, text: string) => void } {
  mkdirSync(SCRATCH, { recursive: true });
  const dir = mkdtempSync(join(SCRATCH, 'tdd-gate-'));
  worlds.push(dir);
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  const write = (path: string, text: string) => { mkdirSync(join(dir, path, '..'), { recursive: true }); writeFileSync(join(dir, path), text); };
  git('init', '-q');
  git('config', 'user.email', 'gate@test');
  git('config', 'user.name', 'gate');
  write('scripts/sum.ts', 'export const sum = (a: number, b: number) => a + b;\n');
  write('scripts/sum.test.ts', "import { expect, it } from 'vitest';\nimport { sum } from './sum.js';\nit('adds', () => { expect(sum(1, 2)).toBe(3); });\n");
  git('add', '-A');
  git('commit', '-q', '-m', 'start');
  return { dir, git, write };
}

const edit = (dir: string, path: string) => hookAnswer({ tool_name: 'Edit', tool_input: { file_path: join(dir, path) }, cwd: dir });
const commit = (dir: string) => hookAnswer({ tool_name: 'Bash', tool_input: { command: 'git commit -m change' }, cwd: dir });
const denied = (answer: Awaited<ReturnType<typeof hookAnswer>>) => answer?.hookSpecificOutput.permissionDecision === 'deny' ? answer.hookSpecificOutput.permissionDecisionReason : undefined;

describe('the red-green gate on a real repository', () => {
  it('refuses a source edit until a new test fails, then refuses the commit until it passes', async () => {
    const { dir, git, write } = aRepo();
    expect(denied(await edit(dir, 'scripts/sum.ts'))).toMatch(/write the failing test first/);

    write('scripts/sum.test.ts', "import { expect, it } from 'vitest';\nimport { sum } from './sum.js';\nit('adds', () => { expect(sum(1, 2)).toBe(3); });\nit('adds three', () => { expect(sum(1, 2, 3)).toBe(6); });\n");
    expect(await edit(dir, 'scripts/sum.ts')).toBeUndefined();

    write('scripts/sum.ts', 'export const sum = (a: number, b: number) => a + b;\n// unfinished\n');
    git('add', '-A');
    expect(denied(await commit(dir))).toMatch(/do not pass yet/);

    write('scripts/sum.ts', 'export const sum = (...all: number[]) => all.reduce((total, n) => total + n, 0);\n');
    git('add', '-A');
    expect(await commit(dir)).toBeUndefined();
  });

  it('lets a removal through that trims a test still passing, with no red, yet holds one that adds a new test file to red first', async () => {
    const { dir, git, write } = aRepo();
    write('scripts/sum.ts', 'export const sum = (a: number, b: number) => a + b;\nexport const twice = (a: number) => a * 2;\nexport const thrice = (a: number) => a * 3;\n');
    write('scripts/sum.test.ts', "import { expect, it } from 'vitest';\nimport { sum, thrice, twice } from './sum.js';\nit('adds', () => { expect(sum(1, 2)).toBe(3); });\nit('doubles', () => { expect(twice(2)).toBe(4); });\nit('triples', () => { expect(thrice(2)).toBe(6); });\n");
    git('add', '-A');
    git('commit', '-q', '-m', 'more');

    write('scripts/sum.ts', 'export const sum = (a: number, b: number): number => a + b;\n');
    write('scripts/sum.test.ts', "import { expect, it } from 'vitest';\nimport { sum } from './sum.js';\nit('adds', () => { expect(sum(1, 2)).toBe(3); });\n");
    write('scripts/other.test.ts', "import { expect, it } from 'vitest';\nit('is new', () => { expect(1).toBe(1); });\n");
    git('add', '-A');
    expect(denied(await commit(dir))).toMatch(/never seen failing/);

    git('rm', '-q', '--cached', 'scripts/other.test.ts');
    rmSync(join(dir, 'scripts/other.test.ts'));
    expect(await commit(dir)).toBeUndefined();
  });

  it('takes a test moved with the code it tests as moved, not new, so a removal that moves it needs no red', async () => {
    const { dir, git, write } = aRepo();
    write('scripts/sum.ts', 'export const sum = (a: number, b: number) => a + b;\nexport const twice = (a: number) => a * 2;\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'more');

    write('scripts/sum.ts', 'export const sum = (a: number, b: number): number => a + b;\n');
    mkdirSync(join(dir, 'scripts/math'), { recursive: true });
    git('mv', 'scripts/sum.test.ts', 'scripts/math/sum.test.ts');
    write('scripts/math/sum.test.ts', "import { expect, it } from 'vitest';\nimport { sum } from '../sum.js';\nit('adds', () => { expect(sum(1, 2)).toBe(3); });\n");
    git('add', '-A');
    expect(await commit(dir)).toBeUndefined();
  });

  it('holds a source file moved to a new place to red-green like any other source change', async () => {
    const { dir, git, write } = aRepo();
    const many = Array.from({ length: 12 }, (_, at) => `export const plus${at} = (a: number) => a + ${at};\n`).join('');
    write('scripts/many.ts', many);
    git('add', '-A');
    git('commit', '-q', '-m', 'many');
    mkdirSync(join(dir, 'scripts/math'), { recursive: true });
    git('mv', 'scripts/many.ts', 'scripts/math/many.ts');
    write('scripts/math/many.ts', `${many}export const unproven = (a: number) => a - 1;\n`);
    git('add', '-A');
    expect(git('diff', '--cached', '--name-status')).toMatch(/^R/m);
    expect(denied(await commit(dir))).toMatch(/no test/);
  });

  it('counts a changed shared suite through the test files that import it, letting the edit through once one of them fails and refusing while they pass', async () => {
    const { dir, git, write } = aRepo();
    write('scripts/testing/sum-behaviour.ts', "import { expect, it } from 'vitest';\nimport { sum } from '../sum.js';\nexport const sumBehaviour = () => { it('adds', () => { expect(sum(1, 2)).toBe(3); }); };\n");
    write('scripts/sum.test.ts', "import { sumBehaviour } from './testing/sum-behaviour.js';\nsumBehaviour();\n");
    git('add', '-A');
    git('commit', '-q', '-m', 'a shared suite');

    write('scripts/testing/sum-behaviour.ts', "import { expect, it } from 'vitest';\nimport { sum } from '../sum.js';\nexport const sumBehaviour = () => { it('adds', () => { expect(sum(1, 2)).toBe(3); }); it('adds again', () => { expect(sum(2, 2)).toBe(4); }); };\n");
    expect(denied(await edit(dir, 'scripts/sum.ts'))).toMatch(/make it fail first: the new or changed tests \(scripts\/sum\.test\.ts\) already pass/);

    write('scripts/testing/sum-behaviour.ts', "import { expect, it } from 'vitest';\nimport { sum } from '../sum.js';\nexport const sumBehaviour = () => { it('adds', () => { expect(sum(1, 2)).toBe(3); }); it('adds three', () => { expect((sum as (...all: number[]) => number)(1, 2, 3)).toBe(6); }); };\n");
    expect(await edit(dir, 'scripts/sum.ts')).toBeUndefined();
  });

  it('refuses a new test that already passes, since it shows nothing missing', async () => {
    const { dir, write } = aRepo();
    write('scripts/sum.test.ts', "import { expect, it } from 'vitest';\nimport { sum } from './sum.js';\nit('adds', () => { expect(sum(1, 2)).toBe(3); });\nit('adds again', () => { expect(sum(2, 2)).toBe(4); });\n");
    expect(denied(await edit(dir, 'scripts/sum.ts'))).toMatch(/make it fail first/);
  });

  it('lets a refactor commit through when the file\'s own tests stay green, and a plan edit through at any time', async () => {
    const { dir, git, write } = aRepo();
    expect(await hookAnswer({ tool_name: 'Edit', tool_input: { file_path: join(dir, 'CLAUDE.md') }, cwd: dir })).toBeUndefined();
    write('scripts/sum.ts', 'export const sum = (a: number, b: number): number => b + a;\n');
    git('add', '-A');
    expect(await commit(dir)).toBeUndefined();
  });

  it('lets a declared refactor edit source with no new test, once the touched code\'s tests are green, and refuses it while they are red', async () => {
    const { dir, git, write } = aRepo();
    expect(await startRefactor(dir, ['scripts/sum.ts'])).toEqual({ ok: true });
    expect(await edit(dir, 'scripts/sum.ts')).toBeUndefined();
    write('scripts/sum.ts', 'export const sum = (a: number, b: number): number => b + a;\n');
    git('add', '-A');
    expect(await commit(dir)).toBeUndefined();

    write('scripts/sum.test.ts', "import { expect, it } from 'vitest';\nimport { sum } from './sum.js';\nit('adds', () => { expect(sum(1, 2)).toBe(4); });\n");
    git('add', '-A');
    git('commit', '-q', '--no-verify', '-m', 'a red test, for the case');
    const refused = await startRefactor(dir, ['scripts/sum.ts']);
    expect(refused.ok).toBe(false);
    expect(!refused.ok && refused.why).toMatch(/green first/);
  });

  it('lets a file that only re-exports others be refactored once the tests of the files that import it are green, and refuses it while they are red or while nothing that imports it is tested', async () => {
    const { dir, git, write } = aRepo();
    write('scripts/barrel.ts', "export { sum } from './sum.js';\n");
    write('scripts/total.ts', "import { sum } from './barrel.js';\nexport const total = (all: number[]) => all.reduce(sum, 0);\n");
    write('scripts/total.test.ts', "import { expect, it } from 'vitest';\nimport { total } from './total.js';\nit('totals', () => { expect(total([1, 2, 3])).toBe(6); });\n");
    write('scripts/loose.ts', "export { sum as add } from './sum.js';\n");
    git('add', '-A');
    git('commit', '-q', '--no-verify', '-m', 'a barrel');

    const untested = await startRefactor(dir, ['scripts/loose.ts']);
    expect(!untested.ok && untested.why).toMatch(/no test next to it/);

    expect(await startRefactor(dir, ['scripts/barrel.ts'])).toEqual({ ok: true });
    expect(await edit(dir, 'scripts/barrel.ts')).toBeUndefined();

    write('scripts/total.test.ts', "import { expect, it } from 'vitest';\nimport { total } from './total.js';\nit('totals', () => { expect(total([1, 2, 3])).toBe(7); });\n");
    git('add', '-A');
    git('commit', '-q', '--no-verify', '-m', 'a red test, for the case');
    const red = await startRefactor(dir, ['scripts/barrel.ts']);
    expect(!red.ok && red.why).toMatch(/green first/);
  });

  it('judges the checkout a command moves into before it commits, not the one the session started in', async () => {
    const { dir, write, git } = aRepo();
    write('scripts/other.ts', 'export const other = 1;\n');
    git('add', '-A');
    const elsewhere = REPO;
    expect(denied(await hookAnswer({ tool_name: 'Bash', tool_input: { command: `cd ${dir} && git commit -m change` }, cwd: elsewhere }))).toMatch(/no test/);
    expect(denied(await hookAnswer({ tool_name: 'Bash', tool_input: { command: `git -C ${dir} commit -m change` }, cwd: elsewhere }))).toMatch(/no test/);
  });

  it('lets a merge commit through, since each side was held to red-green where it was made', async () => {
    const { dir, git, write } = aRepo();
    git('checkout', '-q', '-b', 'side');
    write('scripts/other.ts', 'export const other = 1;\n');
    git('add', '-A');
    git('commit', '-q', '--no-verify', '-m', 'side work');
    git('checkout', '-q', '-');
    write('scripts/third.ts', 'export const third = 1;\n');
    git('add', '-A');
    git('commit', '-q', '--no-verify', '-m', 'main work');
    git('merge', '--no-commit', '--no-ff', 'side');
    expect(await commit(dir)).toBeUndefined();
  });

  it('lets source be edited while a merge is being resolved and runs none of the tests the merge brings', async () => {
    const { dir, git, write } = aRepo();
    git('checkout', '-q', '-b', 'side');
    write('scripts/sum.test.ts', "import { writeFileSync } from 'node:fs';\nimport { it } from 'vitest';\nit('ran', () => { writeFileSync('ran', ''); });\n");
    git('add', '-A');
    git('commit', '-q', '--no-verify', '-m', 'side work');
    git('checkout', '-q', '-');
    write('scripts/third.ts', 'export const third = 1;\n');
    git('add', '-A');
    git('commit', '-q', '--no-verify', '-m', 'main work');
    git('merge', '--no-commit', '--no-ff', 'side');
    expect(await edit(dir, 'scripts/sum.ts')).toBeUndefined();
    expect(existsSync(join(dir, 'ran'))).toBe(false);
  });

  it('starts no cluster test on an edit, and still runs it before the commit', async () => {
    const { dir, git, write } = aRepo();
    write('scripts/sum.integration.test.ts', "import { writeFileSync } from 'node:fs';\nimport { expect, it } from 'vitest';\nimport { sum } from './sum.js';\nit('adds three', () => { writeFileSync('ran', ''); expect((sum as (...all: number[]) => number)(1, 2, 3)).toBe(6); });\n");
    expect(await edit(dir, 'scripts/sum.ts')).toBeUndefined();
    expect(existsSync(join(dir, 'ran'))).toBe(false);
    git('add', '-A', '--', 'scripts/sum.integration.test.ts');
    write('scripts/sum.ts', 'export const sum = (a: number, b: number): number => a + b;\n');
    git('add', '-A');
    vi.stubEnv(TIMED_LOCKS, join(dir, '.git', 'locks'));
    expect(denied(await commit(dir))).toMatch(/do not pass yet/);
    expect(existsSync(join(dir, 'ran'))).toBe(true);
  });

  it('refuses a commit whose tests start clusters while another run holds the turn, naming that run, rather than waiting past its own limit', async () => {
    const { dir, git, write } = aRepo();
    const locks = join(dir, '.git', 'locks');
    write('scripts/sum.integration.test.ts', "import { expect, it } from 'vitest';\nimport { sum } from './sum.js';\nit('adds', () => { expect(sum(2, 2)).toBe(4); });\n");
    expect(await edit(dir, 'scripts/sum.ts')).toBeUndefined();
    write('scripts/sum.ts', 'export const sum = (a: number, b: number): number => b + a;\n');
    git('add', '-A');
    vi.stubEnv(TIMED_LOCKS, locks);
    mkdirSync(join(locks, 'timed-run'), { recursive: true });
    writeFileSync(join(locks, 'timed-run', 'timed-run.holder.json'), JSON.stringify({ worktree: '/other', command: 'gather', since: 'noon', ...thisProcess() }));
    expect(denied(await commit(dir))).toMatch(new RegExp(`gather \\(pid ${process.pid}, in /other\\) is running since noon: commit again once it has ended`));
  });

  it('runs as the hook Claude Code calls, reading the tool call on stdin and writing its refusal, so a gate that cannot start never lets a commit through in silence', () => {
    const { dir, write, git } = aRepo();
    write('scripts/untested.ts', 'export const unproven = 1;\n');
    git('add', '-A');
    const answer = execFileSync(join(REPO, 'node_modules', '.bin', 'tsx'), [join(REPO, 'tests', 'lib', 'tdd-gate-hook.ts')], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git commit -m change' }, cwd: dir }), encoding: 'utf8' });
    expect(JSON.parse(answer).hookSpecificOutput.permissionDecision).toBe('deny');
  });

  it('records red in the checkout the edited file belongs to when the session started in another worktree', async () => {
    const { dir, git } = aRepo();
    const other = `${dir}-second`;
    worlds.push(other);
    git('worktree', 'add', '-q', '-b', 'second', other);
    const inOther = (path: string, text: string) => writeFileSync(join(other, path), text);
    inOther('scripts/sum.test.ts', "import { expect, it } from 'vitest';\nimport { sum } from './sum.js';\nit('adds', () => { expect(sum(1, 2)).toBe(3); });\nit('adds three', () => { expect(sum(1, 2, 3)).toBe(6); });\n");
    expect(await hookAnswer({ tool_name: 'Edit', tool_input: { file_path: join(other, 'scripts/sum.ts') }, cwd: dir })).toBeUndefined();
    inOther('scripts/sum.ts', 'export const sum = (...all: number[]) => all.reduce((total, n) => total + n, 0);\n');
    execFileSync('git', ['-C', other, 'add', '-A']);
    expect(await hookAnswer({ tool_name: 'Bash', tool_input: { command: `git -C ${other} commit -m change` }, cwd: dir })).toBeUndefined();
  });

  it('refuses a commit whose source changed through the shell with no test seen failing', async () => {
    const { dir, git, write } = aRepo();
    write('scripts/other.ts', 'export const other = 1;\n');
    git('add', '-A');
    expect(denied(await commit(dir))).toMatch(/no test/);
  });
});
