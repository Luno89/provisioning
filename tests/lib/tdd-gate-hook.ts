import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { timedRunHolder } from '../tiers/timed-lock.js';
import { here } from './processes.js';
import { commitVerdict, editVerdict, importersOf, importsOf, kindOf, reExportsOnly, runnable, runnersOf, runsFrom, siblingTests, startsClusters, vitestOf, type GateState, type TestRun, type Verdict } from './tdd-gate.js';

export interface HookInput { tool_name: string; tool_input: { file_path?: string; command?: string }; cwd: string }
export interface HookAnswer { hookSpecificOutput: { hookEventName: 'PreToolUse'; permissionDecision: 'deny'; permissionDecisionReason: string } }

const GATE = resolve(import.meta.dirname, '..', '..');
const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const COMMIT = /(^|[;&|]\s*|\s)git\s+(-C\s+\S+\s+)?commit(\s|$)/;

async function git(dir: string, ...args: string[]): Promise<string | undefined> {
  const run = await here.run({ command: 'git', args: ['-C', dir, ...args] });
  return run.code === 0 ? run.stdout.trim() : undefined;
}

const lines = (text: string | undefined) => (text ?? '').split('\n').map((line) => line.trim()).filter(Boolean);

async function changedTests(root: string): Promise<string[]> {
  const status = await here.run({ command: 'git', args: ['-C', root, 'status', '--porcelain=v1', '-uall'] });
  const changed = (status.code === 0 ? status.stdout : '').split('\n').filter((line) => line.length > 3)
    .filter((line) => line[0] !== 'D' && line[1] !== 'D')
    .map((line) => line.slice(3).replace(/^.* -> /, ''))
    .filter((path) => (runnable(path) || kindOf(path) === 'test') && existsSync(join(root, path)));
  if (changed.every(runnable)) return changed;
  const listed = [...lines(await git(root, 'ls-files', '--cached', '--others', '--exclude-standard')), ...changed];
  const candidates = [...new Set(listed)].filter((path) => kindOf(path) === 'test' && /\.(ts|tsx)$/.test(path) && existsSync(join(root, path)));
  const imports = new Map(candidates.map((path) => [path, importsOf(path, readFileSync(join(root, path), 'utf8'))]));
  return runnersOf(changed, imports).filter((path) => existsSync(join(root, path)));
}

async function runTests(root: string, tests: string[]): Promise<TestRun> {
  const byWorkspace = new Map<string, string[]>();
  for (const test of tests) {
    const { workspace, file } = runsFrom(test);
    byWorkspace.set(workspace, [...new Set([...(byWorkspace.get(workspace) ?? []), file])]);
  }
  let passed = true;
  let output = '';
  for (const [workspace, files] of byWorkspace) {
    const run = await here.run({ command: vitestOf(root, GATE, existsSync), args: ['run', ...files], cwd: join(root, workspace), env: { CI: '1', FORCE_COLOR: '0' } });
    output += `${run.stdout}${run.stderr}`;
    if (run.code !== 0) passed = false;
  }
  return { passed, output };
}

async function stateFile(root: string): Promise<string | undefined> {
  const gitDir = await git(root, 'rev-parse', '--absolute-git-dir');
  return gitDir ? join(gitDir, 'koala-tdd.json') : undefined;
}

function readState(file: string | undefined): GateState | undefined {
  if (!file || !existsSync(file)) return undefined;
  return JSON.parse(readFileSync(file, 'utf8')) as GateState;
}

const deny = (why: string): HookAnswer => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `Red-green-refactor gate: ${why}` } });

function answerOf(verdict: Verdict, root: string, head: string, file: string | undefined): HookAnswer | undefined {
  if (!verdict.allow) return deny(verdict.why);
  if (verdict.red && file) writeFileSync(file, JSON.stringify({ head, red: { ...verdict.red, at: new Date().toISOString() } } satisfies GateState));
  void root;
  return undefined;
}

const merging = async (root: string): Promise<boolean> => (await git(root, 'rev-parse', '-q', '--verify', 'MERGE_HEAD')) !== undefined;

function existingDir(file: string): string {
  let dir = dirname(file);
  while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir);
  return dir;
}

async function onEdit(input: HookInput): Promise<HookAnswer | undefined> {
  const target = input.tool_input.file_path;
  if (!target) return undefined;
  const absolute = isAbsolute(target) ? target : resolve(input.cwd, target);
  const root = await git(existingDir(absolute), 'rev-parse', '--show-toplevel');
  if (!root) return undefined;
  const path = relative(root, absolute);
  if (path.startsWith('..') || kindOf(path) !== 'source') return undefined;
  if (await merging(root)) return undefined;
  const head = await git(root, 'rev-parse', 'HEAD') ?? '';
  const file = await stateFile(root);
  const state = readState(file);
  if (state?.head === head && (state.red || state.refactor?.files.includes(path))) return undefined;
  const tests = await changedTests(root);
  const quick = tests.filter((path) => !startsClusters(path));
  const verdict = editVerdict(state, head, tests, quick.length > 0 ? await runTests(root, quick) : undefined, tests.filter(startsClusters));
  return answerOf(verdict, root, head, file);
}

const unquoted = (word: string): string => word.replace(/^(['"])(.*)\1$/, '$2');

export function commitDir(command: string, cwd: string): string {
  let dir = cwd;
  for (const part of command.split(/&&|\|\||;|\n/)) {
    const words = part.trim().split(/\s+/);
    if (words[0] === 'cd' && words[1]) dir = resolve(dir, unquoted(words[1]));
    if (words[0] === 'git' && /(\s|^)commit(\s|$)/.test(part)) {
      const at = words.indexOf('-C');
      return at >= 0 && words[at + 1] ? resolve(dir, unquoted(words[at + 1]!)) : dir;
    }
  }
  return dir;
}

async function onCommit(input: HookInput): Promise<HookAnswer | undefined> {
  const command = input.tool_input.command ?? '';
  if (!COMMIT.test(command)) return undefined;
  const root = await git(commitDir(command, input.cwd), 'rev-parse', '--show-toplevel');
  if (!root) return undefined;
  if (await merging(root)) return undefined;
  const all = /\s(-a|--all|-am|-a\s)/.test(` ${command}`);
  const numstat = [...lines(await git(root, 'diff', '--cached', '--numstat')), ...(all ? lines(await git(root, 'diff', '--numstat')) : [])];
  const changes = numstat.map((line) => { const [added, removed, path] = line.split('\t'); return { added: Number(added), removed: Number(removed), path: path ?? '' }; });
  const source = changes.filter((change) => kindOf(change.path) === 'source');
  const head = await git(root, 'rev-parse', 'HEAD') ?? '';
  const tests = await changedTests(root);
  const siblings = [...new Set(source.flatMap((change) => siblingTests(change.path, (path) => existsSync(join(root, path)))))];
  const removalsOnly = source.length > 0 && source.every((change) => change.added === 0);
  const total = (key: 'added' | 'removed') => source.reduce((sum, change) => sum + change[key], 0);
  const shrinks = total('removed') > total('added');
  const moved = new Set(lines(await git(root, 'diff', '--cached', '-M', '--name-status')).filter((line) => line.startsWith('R')).map((line) => line.split('\t')[2]));
  const atHead = await Promise.all(tests.map(async (path) => (await git(root, 'cat-file', '-e', `HEAD:${path}`)) !== undefined));
  const newTests = tests.filter((path, at) => !moved.has(path) && !atHead[at]);
  const toRun = tests.length > 0 ? tests : siblings;
  const runsTests = source.length > 0 && !removalsOnly && toRun.length > 0;
  const holder = runsTests && toRun.some(startsClusters) ? await timedRunHolder(process.env) : undefined;
  if (holder) return deny(`this commit's tests start clusters, and ${holder.command} (pid ${holder.pid}, in ${holder.worktree}) is running since ${holder.since}: commit again once it has ended`);
  const run = runsTests ? await runTests(root, toRun) : undefined;
  const verdict = commitVerdict({ state: readState(await stateFile(root)), head, source: source.map((change) => change.path), removalsOnly, shrinks, newTests, changedTests: tests, siblings, run });
  return answerOf(verdict, root, head, undefined);
}

export type RefactorStart = { ok: true } | { ok: false; why: string };

export async function startRefactor(cwd: string, files: string[]): Promise<RefactorStart> {
  const root = await git(cwd, 'rev-parse', '--show-toplevel');
  if (!root) return { ok: false, why: `${cwd} is not in a git checkout` };
  const paths = files.map((path) => relative(root, resolve(cwd, path)));
  const notSource = paths.filter((path) => kindOf(path) !== 'source');
  if (notSource.length > 0) return { ok: false, why: `${notSource.join(', ')} is not source the gate holds, so it needs no refactor step` };
  const exists = (candidate: string) => existsSync(join(root, candidate));
  const testsOf = new Map(paths.map((path) => [path, siblingTests(path, exists)]));
  const reExports = paths.filter((path) => testsOf.get(path)!.length === 0 && exists(path) && reExportsOnly(readFileSync(join(root, path), 'utf8')));
  if (reExports.length > 0) {
    const sources = lines(await git(root, 'ls-files', '--cached', '--others', '--exclude-standard')).filter((path) => kindOf(path) === 'source' && /\.(ts|tsx)$/.test(path) && exists(path));
    const imports = new Map(sources.map((path) => [path, importsOf(path, readFileSync(join(root, path), 'utf8'))]));
    for (const path of reExports) testsOf.set(path, [...new Set(importersOf(path, imports).flatMap((importer) => siblingTests(importer, exists)))]);
  }
  const siblings = [...new Set([...testsOf.values()].flat())];
  const untested = paths.filter((path) => testsOf.get(path)!.length === 0);
  if (untested.length > 0) return { ok: false, why: `${untested.join(', ')} has no test next to it, and if it only re-exports others no file that imports it has one either, so a refactor could not show it kept its behaviour: write its test first` };
  const run = await runTests(root, siblings);
  if (!run.passed) return { ok: false, why: `make the touched code's tests green first; a refactor starts and ends green:\n${run.output.split('\n').filter((line) => line.trim()).slice(-15).join('\n')}` };
  const file = await stateFile(root);
  const head = await git(root, 'rev-parse', 'HEAD') ?? '';
  const state = readState(file);
  const kept = state?.head === head ? state : { head };
  if (file) writeFileSync(file, JSON.stringify({ ...kept, refactor: { files: [...new Set([...(kept.refactor?.files ?? []), ...paths])], at: new Date().toISOString() } } satisfies GateState));
  return { ok: true };
}

export async function hookAnswer(input: HookInput): Promise<HookAnswer | undefined> {
  if (EDITS.has(input.tool_name)) return onEdit(input);
  if (input.tool_name === 'Bash') return onCommit(input);
  return undefined;
}

async function asProgram(): Promise<void> {
  if (process.argv[2] === 'refactor') {
    const started = await startRefactor(process.cwd(), process.argv.slice(3));
    process.stdout.write(started.ok ? `refactor of ${process.argv.slice(3).join(', ')} started: its tests are green, keep them green and commit\n` : `${started.why}\n`);
    process.exitCode = started.ok ? 0 : 1;
    return;
  }
  const input = JSON.parse(readFileSync(0, 'utf8')) as HookInput;
  const answer = await hookAnswer(input);
  if (answer) process.stdout.write(JSON.stringify(answer));
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  asProgram().catch((err: unknown) => {
    process.stderr.write(`the red-green gate could not judge this: ${(err as Error).stack ?? String(err)}\n`);
    process.exitCode = 2;
  });
}
