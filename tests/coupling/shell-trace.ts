import { execFileSync, spawnSync, type SpawnSyncOptionsWithStringEncoding, type SpawnSyncReturns } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { Ran, RanRange } from './collect.js';
import ts from 'typescript';

const ROOT = resolve(import.meta.dirname, '..', '..');
const MARK = /^\++@@([^@]*)@@([^@]*)@@(\d+)@@ /;

const PRELUDE = [
  'COUPLING_SHELL_DIR=$PWD',
  'exec 19>>"$COUPLING_SHELL_TRACE"',
  'BASH_XTRACEFD=19',
  "PS4='+@@${COUPLING_SHELL_DIR}@@${COUPLING_SHELL_AS:-${BASH_SOURCE[0]-}}@@${LINENO}@@ '",
  'set -x',
  '',
].join('\n');

const quoted = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;

export function writePrelude(dir: string): string {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'shell-prelude.sh');
  if (!existsSync(file)) writeFileSync(file, PRELUDE);
  return file;
}

export function traceInto(dir: string): () => void {
  const kept = { COUPLING_SHELL_TRACE: process.env['COUPLING_SHELL_TRACE'], COUPLING_SHELL_PRELUDE: process.env['COUPLING_SHELL_PRELUDE'] };
  process.env['COUPLING_SHELL_TRACE'] = join(dir, 'run.trace');
  process.env['COUPLING_SHELL_PRELUDE'] = writePrelude(dir);
  return () => {
    for (const [name, value] of Object.entries(kept)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
}

interface Tracing { trace: string; prelude: string }

let shIsBash: boolean | undefined;

function tracing(): Tracing | undefined {
  const trace = process.env.COUPLING_SHELL_TRACE;
  const prelude = process.env.COUPLING_SHELL_PRELUDE;
  if (!trace || !prelude) return undefined;
  shIsBash ??= execFileSync('sh', ['-c', 'printf %s "${BASH_VERSION-}"'], { encoding: 'utf8' }) !== '';
  if (!shIsBash) throw new Error('coupling coverage traces scripts with bash, and sh here is not bash');
  return { trace, prelude };
}

const startLine = (trace: Tracing, as?: string): string => `${as ? `COUPLING_SHELL_AS=${quoted(as)}; ` : ''}COUPLING_SHELL_TRACE=${quoted(trace.trace)}; . ${quoted(trace.prelude)}`;

export interface Assembly { template: string; inserted: string; mark: string }

interface Placed { assembled: string; template: string; inserted: string; at: number; count: number }

const PLACED = 'assembled.jsonl';

export function runAssembled(assembled: string, from: Assembly, args: readonly string[] = [], options: { posix?: boolean } = {}): ShellRun {
  const trace = tracing();
  if (trace) {
    const at = readFileSync(from.template, 'utf8').split('\n').indexOf(from.mark) + 1;
    if (at < 1) throw new Error(`${from.template} has no line ${from.mark}`);
    const count = readFileSync(from.inserted, 'utf8').split('\n').length - 1;
    const placed: Placed = { assembled: resolve(assembled), template: resolve(from.template), inserted: resolve(from.inserted), at, count };
    appendFileSync(join(dirname(trace.trace), PLACED), `${JSON.stringify(placed)}\n`);
  }
  return runScript(assembled, args, options);
}

function placedAt(trace: string): Map<string, Placed> {
  const file = join(dirname(trace), PLACED);
  const placed = new Map<string, Placed>();
  if (!existsSync(file)) return placed;
  for (const line of readFileSync(file, 'utf8').split('\n')) if (line) { const one = JSON.parse(line) as Placed; placed.set(one.assembled, one); }
  return placed;
}

function placeLine(one: Placed, line: number): { file: string; line: number } {
  if (line < one.at) return { file: one.template, line };
  if (line < one.at + one.count) return { file: one.inserted, line: line - one.at + 1 };
  if (line === one.at + one.count) return { file: one.template, line: one.at };
  return { file: one.template, line: line - one.count };
}

export interface ShellRun { command: 'sh' | 'bash'; args: string[]; env: Record<string, string> }

export function runScript(file: string, args: readonly string[] = [], options: { posix?: boolean } = {}): ShellRun {
  const command = options.posix ? 'sh' : 'bash';
  const path = resolve(file);
  const trace = tracing();
  if (!trace) return { command, args: [path, ...args], env: {} };
  return { command, args: ['-c', `${startLine(trace)}; . "$0" "$@"`, path, ...args], env: { BASH_ENV: trace.prelude, COUPLING_SHELL_TRACE: trace.trace } };
}

export function spawnScript(file: string, args: readonly string[], options: SpawnSyncOptionsWithStringEncoding & { posix?: boolean; assembly?: Assembly }): SpawnSyncReturns<string> {
  const { posix, assembly, ...spawnOptions } = options;
  const shell = assembly ? runAssembled(file, assembly, args, posix ? { posix } : {}) : runScript(file, args, posix ? { posix } : {});
  return spawnSync(shell.command, shell.args, { ...spawnOptions, env: { ...(spawnOptions.env ?? process.env), ...shell.env } });
}

export function functionLines(text: string, name: string): { from: number; to: number } {
  const lines = text.split('\n');
  const from = lines.findIndex((line) => new RegExp(`^${name}\\(\\) \\{`).test(line));
  if (from < 0) throw new Error(`no function ${name}`);
  const to = lines.findIndex((line, at) => at > from && line === '}');
  if (to < 0) throw new Error(`function ${name} has no closing brace at the start of a line`);
  return { from: from + 1, to: to + 1 };
}

export function scriptExcerpt(file: string, functions: readonly string[], then: string): string {
  const path = resolve(file);
  const lines = readFileSync(path, 'utf8').split('\n');
  const kept = new Set<number>();
  for (const name of functions) {
    const { from, to } = functionLines(lines.join('\n'), name);
    if (from === 1) throw new Error(`${name} starts on the first line, which the excerpt needs`);
    for (let line = from; line <= to; line += 1) kept.add(line);
  }
  const trace = tracing();
  const body = lines.map((line, at) => (kept.has(at + 1) ? line : ''));
  if (trace) body[0] = startLine(trace, path);
  return `${body.join('\n')}\n${then}`;
}

export function excerptEnv(): Record<string, string> {
  const trace = tracing();
  return trace ? { BASH_ENV: trace.prelude, COUPLING_SHELL_TRACE: trace.trace } : {};
}

function continued(lines: readonly string[]): number[] {
  const startOf: number[] = [];
  let start = 1;
  lines.forEach((line, at) => {
    startOf[at + 1] = start;
    if (!line.endsWith('\\')) start = at + 2;
  });
  return startOf;
}

const UNIT_HEADER = /^#@@([^@]+)@@([^@]+)$/;

export function shellUnitRuns(dir: string, root = ROOT): Ran[] {
  if (!existsSync(dir)) return [];
  const runs = new Map<string, Record<string, RanRange[]>>();
  for (const name of readdirSync(dir).filter((entry) => entry.endsWith('.trace')).sort()) {
    const trace = join(dir, name);
    const header = UNIT_HEADER.exec(readFileSync(trace, 'utf8').split('\n', 1)[0] ?? '');
    if (!header) throw new Error(`${trace} does not start by naming its bats file and the script under test`);
    const testFile = relative(root, header[1]!);
    const script = relative(root, header[2]!);
    const files = runs.get(testFile) ?? {};
    for (const range of shellRan(trace, root)[script] ?? []) (files[script] ??= []).push(range);
    runs.set(testFile, files);
  }
  return [...runs].map(([testFile, files]) => ({ testFile, files }));
}

export function shellRan(trace: string, root = ROOT): Record<string, RanRange[]> {
  if (!existsSync(trace)) return {};
  const counts = new Map<string, Map<number, number>>();
  const placed = placedAt(trace);
  for (const line of readFileSync(trace, 'utf8').split('\n')) {
    const found = MARK.exec(line);
    if (!found) continue;
    const [, dir, source, at] = found;
    if (!source || source === 'bash' || source === 'sh') continue;
    const absolute = isAbsolute(source) ? source : join(dir!, source);
    const one = placed.get(absolute);
    const where = one ? placeLine(one, Number(at)) : { file: absolute, line: Number(at) };
    const file = relative(root, where.file);
    if (file.startsWith('..') || !file.endsWith('.sh') || !existsSync(join(root, file))) continue;
    const lines = counts.get(file) ?? new Map<number, number>();
    lines.set(where.line, (lines.get(where.line) ?? 0) + 1);
    counts.set(file, lines);
  }
  const ran: Record<string, RanRange[]> = {};
  for (const [file, lines] of counts) {
    const text = readFileSync(join(root, file), 'utf8').split('\n');
    const startOf = continued(text);
    const groups = new Map<number, number>();
    for (const [line, count] of lines) {
      if (line > text.length) continue;
      const start = startOf[line] ?? line;
      groups.set(start, (groups.get(start) ?? 0) + count);
    }
    ran[file] = [...groups].sort(([a], [b]) => a - b).map(([start, count]) => {
      let end = start;
      while (end < text.length && text[end - 1]!.endsWith('\\')) end += 1;
      return { start: { line: start, column: 1 }, end: { line: end, column: Number.MAX_SAFE_INTEGER }, count };
    });
  }
  return ran;
}

const SHELL_STARTERS = new Set(['spawn', 'spawnSync', 'execFile', 'execFileSync']);

export function startsAShell(file: string, text: string): boolean {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  let starts = false;
  const visit = (node: ts.Node): void => {
    if (starts) return;
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && SHELL_STARTERS.has(node.expression.text)) {
      const first = node.arguments[0];
      if (first && ts.isStringLiteralLike(first) && (first.text === 'sh' || first.text === 'bash')) { starts = true; return; }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return starts;
}
