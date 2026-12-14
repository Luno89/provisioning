import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { RanRange } from './collect.js';
import type { Graph, Unit } from './graph.js';
import { readByGather, scriptReaders, SHELL_SCRIPT } from '../lib/gates.js';
import { changedBase, changedLinesIn, JUDGED_FROM, type LineSpan } from './v2.js';

const CODE = /\.(ts|tsx|mts|mjs|js|cjs)$/;
const UNREAD = /\.md$/;
const SEEN_BY_EVERY_TEST = [/(^|\/)vitest\.[^/]*\.ts$/, /(^|\/)vitest\.config\.ts$/, /^tests\/tiers\/(?!.*\.test\.ts$)/, /^tests\/coupling\/(vitest-setup|collect|shell-trace|live|staged|proof-reporter|proof-store|ran-record)\.ts$/, /(^|\/)package\.json$/, /(^|\/)tsconfig[^/]*\.json$/];

export type Rerun = { full: true; because: string } | { full: false; tests: string[]; unheld: string[] };

const isModule = (range: RanRange): boolean => range.fn === '' && range.start.line === 1 && range.start.column === 1;

export function ranLine(ranges: readonly RanRange[], line: number): boolean {
  if (ranges.some((range) => range.fn === undefined && range.count === 0 && range.start.line < line && range.end.line > line)) return false;
  let inner: RanRange | undefined;
  for (const range of ranges) {
    if (range.fn === undefined || isModule(range) || range.start.line > line || range.end.line < line) continue;
    if (!inner || range.end.line - range.start.line < inner.end.line - inner.start.line) inner = range;
  }
  return inner ? inner.count > 0 : true;
}

export interface Change { whole: readonly string[]; lines: Readonly<Record<string, readonly LineSpan[]>>; removedAfter: Readonly<Record<string, readonly number[]>> }

const holds = (unit: Unit, line: number): boolean => unit.ends !== undefined && unit.line <= line && unit.ends.line >= line;

function changedUnitsIn(inFile: readonly Unit[], file: string, change: Change): Unit[] {
  if (change.whole.includes(file)) return [...inFile];
  const functions = inFile.filter((unit) => unit.name !== '(module)');
  const found = new Set<Unit>();
  let outside = false;
  const take = (holding: readonly Unit[]): void => {
    if (holding.length === 0) outside = true;
    for (const unit of holding) found.add(unit);
  };
  for (const [from, to] of change.lines[file] ?? []) for (let line = from; line <= to; line += 1) take(functions.filter((unit) => holds(unit, line)));
  for (const line of change.removedAfter[file] ?? []) take(functions.filter((unit) => holds(unit, line) && holds(unit, line + 1)));
  return outside ? [...inFile] : [...found];
}

const pathsOf = (change: Change): string[] => [...new Set([...change.whole, ...Object.keys(change.lines), ...Object.keys(change.removedAfter)])];

export function gatherChange(change: Change): Change {
  const read = new Set(readByGather(pathsOf(change)));
  return {
    whole: change.whole.filter((path) => read.has(path)),
    lines: Object.fromEntries(Object.entries(change.lines).filter(([path]) => read.has(path))),
    removedAfter: Object.fromEntries(Object.entries(change.removedAfter).filter(([path]) => read.has(path))),
  };
}

export function testsToRerun(graph: Graph, change: Change, tests: readonly string[]): Rerun {
  const files = pathsOf(change);
  if (files.length === 0) return { full: false, tests: [], unheld: [] };
  const unseen = files.find((file) => !UNREAD.test(file) && (!CODE.test(file) || SEEN_BY_EVERY_TEST.some((pattern) => pattern.test(file))));
  if (unseen) return { full: true, because: unseen };
  const byFile = new Map<string, Unit[]>();
  for (const unit of Object.values(graph.units)) byFile.set(unit.file, [...(byFile.get(unit.file) ?? []), unit]);
  const runnable = new Set(tests);
  const outsideGraph = files.find((file) => CODE.test(file) && !runnable.has(file) && !byFile.has(file));
  if (outsideGraph) return { full: true, because: `${outsideGraph}, code the graph does not hold` };
  const reached = testsReaching(graph, files.flatMap((file) => changedUnitsIn(byFile.get(file) ?? [], file, change).map((unit) => unit.id)), tests);
  const picked = new Set([...files.filter((file) => runnable.has(file)), ...reached]);
  return { full: false, tests: [...picked].sort(), unheld: tests.filter((test) => !byFile.has(test)).sort() };
}

export interface ShellReaders { referencing: (literal: string) => readonly string[]; read: (file: string) => string; importers: (helpers: readonly string[]) => readonly string[] }

const BATS = /\.bats$/;

function scriptTests(script: string, graph: Graph, tests: readonly string[], byFile: ReadonlyMap<string, Unit[]>, shell: ShellReaders): { tests: string[] } | { because: string } {
  const { readers } = scriptReaders(script, shell.referencing, shell.read);
  if (readers.length === 0) return { because: `${script}, which no test runs` };
  const reached = new Set<string>();
  const helpers: string[] = [];
  for (const reader of readers) {
    if (BATS.test(reader)) continue;
    if (tests.includes(reader)) reached.add(reader);
    else if (CODE.test(reader) && byFile.has(reader)) for (const test of testsReaching(graph, byFile.get(reader)!.map((unit) => unit.id), tests)) reached.add(test);
    else if (CODE.test(reader)) helpers.push(reader);
    else return { because: `${script}, which ${reader} runs, a file the coupler's plan cannot follow` };
  }
  for (const test of shell.importers(helpers)) reached.add(test);
  return { tests: [...reached] };
}

export function rerunWithScripts(graph: Graph, change: Change, tests: readonly string[], shell: ShellReaders): Rerun {
  const scripts = pathsOf(change).filter((path) => SHELL_SCRIPT.test(path));
  const rest: Change = {
    whole: change.whole.filter((path) => !scripts.includes(path)),
    lines: Object.fromEntries(Object.entries(change.lines).filter(([path]) => !scripts.includes(path))),
    removedAfter: Object.fromEntries(Object.entries(change.removedAfter).filter(([path]) => !scripts.includes(path))),
  };
  const plan = testsToRerun(graph, rest, tests);
  if (plan.full) return plan;
  const byFile = new Map<string, Unit[]>();
  for (const unit of Object.values(graph.units)) byFile.set(unit.file, [...(byFile.get(unit.file) ?? []), unit]);
  const reached = new Set(plan.tests);
  for (const script of scripts) {
    const placed = scriptTests(script, graph, tests, byFile, shell);
    if ('because' in placed) return { full: true, because: placed.because };
    for (const test of placed.tests) reached.add(test);
  }
  return { ...plan, tests: [...reached].sort() };
}

export type FilesToRerun ={ full: true; because: string } | { full: false; files: string[]; of: number };

export const filesToRerun = (plan: Rerun, of: number, failed: readonly string[]): FilesToRerun =>
  plan.full ? { full: true, because: `the coupler's plan runs every tier test file for ${plan.because}` } : { full: false, files: [...new Set([...plan.tests, ...plan.unheld, ...failed])].sort(), of };

export function testsReaching(graph: Graph, from: readonly string[], tests: readonly string[]): string[] {
  const runnable = new Set(tests);
  const callers = new Map<string, string[]>();
  for (const edge of graph.edges) for (const to of edge.to) callers.set(to, [...(callers.get(to) ?? []), edge.from]);
  const picked = new Set<string>();
  const seen = new Set<string>();
  const waiting = [...from];
  for (let next = waiting.pop(); next !== undefined; next = waiting.pop()) {
    if (seen.has(next)) continue;
    seen.add(next);
    const file = graph.units[next]?.file;
    if (file !== undefined && runnable.has(file)) picked.add(file);
    waiting.push(...(callers.get(next) ?? []));
  }
  return [...picked].sort();
}

const git = (root: string, args: readonly string[], input?: string): string => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, ...(input === undefined ? {} : { input }) });

export function fileHashes(root: string, paths: readonly string[]): Record<string, string> {
  const hashes: Record<string, string> = {};
  for (const line of git(root, ['ls-files', '-s', '--', ...paths]).split('\n').filter(Boolean)) {
    const [meta, file] = line.split('\t');
    hashes[file!] = meta!.split(' ')[1]!;
  }
  const touched = [
    ...git(root, ['diff', '--name-only', 'HEAD', '--', ...paths]).split('\n'),
    ...git(root, ['ls-files', '--others', '--exclude-standard', '--', ...paths]).split('\n'),
  ].filter(Boolean);
  const present = touched.filter((file) => existsSync(join(root, file)));
  for (const file of touched) if (!present.includes(file)) delete hashes[file];
  if (present.length > 0) {
    const kept = git(root, ['hash-object', '-w', '--stdin-paths'], `${present.join('\n')}\n`).split('\n').filter(Boolean);
    present.forEach((file, index) => { hashes[file] = kept[index]!; });
  }
  return hashes;
}

export const changeBetween = (root: string, base: string, head: string): Change =>
  changedLinesIn(git(root, ['diff', '-U0', '--no-color', '--no-ext-diff', base, head]));

export function changeInCheckout(root: string): Change {
  const lines = (text: string): string[] => text.split('\n').filter(Boolean);
  const shipped = git(root, ['merge-base', 'HEAD', 'origin/main']).trim();
  const ancestry = spawnSync('git', ['merge-base', '--is-ancestor', JUDGED_FROM, shipped], { cwd: root, encoding: 'utf8' });
  if (ancestry.status !== 0 && ancestry.status !== 1) throw new Error(`git could not say whether ${JUDGED_FROM} is shipped: ${ancestry.stderr.trim()}`);
  const diff = changedLinesIn(git(root, ['diff', '-U0', '--no-color', '--no-ext-diff', changedBase({ shipped, startShipped: ancestry.status === 0 })]));
  const untracked = lines(git(root, ['ls-files', '--others', '--exclude-standard']));
  return { whole: [...new Set([...diff.whole, ...untracked])], lines: diff.lines, removedAfter: diff.removedAfter };
}
