import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { RanRange } from './collect.js';
import { isTest, type Graph, type Unit } from './graph.js';
import { linesAcross, type InHistory, type LineNow, type LinesNow } from './proofs.js';
import type { Configured } from './test-configs.js';
import { LIVE_SUITE, ONLY_NAMES, readByGather, scriptReaders, SHELL_SCRIPT } from '../lib/gates.js';
import { codeRuns, npmRuns } from '../lib/script-runs.js';
import { runsFrom } from '../lib/tdd-gate.js';
import { projectOfTest } from '../tiers/projects.js';
import { changedBase, changedLinesIn, JUDGED_FROM, type LineSpan } from './v2.js';

const CODE = /\.(ts|tsx|mts|mjs|js|cjs)$/;
const UNREAD = /\.md$/;
const SEEN_BY_EVERY_TEST = [/(^|\/)vitest\.[^/]*\.ts$/, /(^|\/)vitest\.config\.ts$/, /^tests\/tiers\/(?!.*\.test\.ts$)/, /^tests\/coupling\/(vitest-setup|collect|shell-trace|live|staged|proof-reporter|proof-store|ran-record)\.ts$/, /(^|\/)package\.json$/, /(^|\/)tsconfig[^/]*\.json$/];

export type Why = { changed: string; by: 'itself' | 'import' | 'name' } | { changed: string; by: 'config'; config: string; project: string; names: string[] };

export interface ReachedThrough { why?: Record<string, Why[]>; unreached?: string[] }

export type Rerun = { full: true; because: string } | ({ full: false; tests: string[]; unheld: string[] } & ReachedThrough);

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

export const pathsOf = (change: Change): string[] => [...new Set([...change.whole, ...Object.keys(change.lines), ...Object.keys(change.removedAfter)])];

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

export interface ShellReaders { referencing: (literal: string) => readonly string[]; read: (file: string) => string; importers: (helpers: readonly string[], change?: Change) => readonly string[]; configured: () => readonly Configured[] }

const BATS = /\.bats$/;
const NPM_SCRIPTS = /(^|\/)package\.json$/;
const EVERY_LIVE_SUITE = "'-live.ts'";

type Reached = { tests: string[] } | { because: string };

interface Reading { graph: Graph; tests: readonly string[]; byFile: ReadonlyMap<string, Unit[]>; shell: ShellReaders; seen: Set<string> }

const basenameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

export const seenByEveryTest = (path: string): boolean => SEEN_BY_EVERY_TEST.some((pattern) => pattern.test(path));

const VITEST_FILE = /(^|\/)vitest\.[^/]*\.ts$/;
const TEST_WORLDS = /^packages\/environments\//;
const IN_A_FIXTURE = /(?:^|\/)(fixture[^/]*)\//;
const isMachinery = (path: string): boolean => CODE.test(path) && (isTest(path) || VITEST_FILE.test(path) || TEST_WORLDS.test(path));

const COVERS_ITS_WORKSPACE: ReadonlyArray<{ path: RegExp; why: string }> = [
  { path: /(^|\/)package\.json$/, why: 'which decides the packages and commands every file it covers runs with, and no import says which' },
  { path: /(^|\/)tsconfig[^/]*\.json$/, why: 'which decides how every file it covers is resolved, and no import says which' },
];

const THROUGH_NAMED = 4;

interface Under { config: Configured; names: string[]; tests: string[] }

function runUnder(reached: readonly string[], at: Reading): Under[] {
  const files = new Set(reached);
  return at.shell.configured().flatMap((config): Under[] => {
    const names = [...new Set([config.config, ...config.names])].filter((name) => files.has(name)).sort();
    return names.length === 0 ? [] : [{ config, names, tests: at.tests.filter((test) => projectOfTest(test) === config.project && runsFrom(test).workspace === config.workspace) }];
  });
}

function throughTestCode(files: readonly string[], at: Reading, change?: Change): { tests: string[]; under: Under[] } {
  const reached = at.shell.importers(files, change);
  return { tests: at.tests.filter((test) => reached.includes(test)), under: runUnder(reached, at) };
}

function placeMachinery(path: string, change: Change, at: Reading): { because: string } | { why: Map<string, Why[]> } {
  const { tests, under } = throughTestCode([path], at, change);
  if (new Set(under.flatMap((one) => one.tests)).size === at.tests.length) {
    const through = [...new Set(under.flatMap(({ names }) => names))].sort();
    const more = through.length > THROUGH_NAMED ? ` and ${through.length - THROUGH_NAMED} more` : '';
    return { because: `${path}, which every project of every workspace runs its test files under, through ${through.slice(0, THROUGH_NAMED).join(', ')}${more}` };
  }
  const why = new Map<string, Why[]>();
  const add = (test: string, one: Why): void => { why.set(test, [...(why.get(test) ?? []), one]); };
  if (at.tests.includes(path)) {
    add(path, { changed: path, by: 'itself' });
    for (const test of tests) if (test !== path) add(test, { changed: path, by: 'import' });
    return { why };
  }
  for (const test of tests) add(test, { changed: path, by: 'import' });
  for (const { config, names, tests: own } of under) for (const test of own) add(test, { changed: path, by: 'config', config: config.config, project: config.project, names });
  const readers = readByGather(at.shell.referencing(path)).filter((file) => file !== path && !ONLY_NAMES(file) && (at.tests.includes(file) || !CODE.test(file)));
  const named = readersReach(path, [path], readers, at);
  if ('because' in named) return named;
  for (const test of named.tests) if (!why.has(test)) add(test, { changed: path, by: 'name' });
  return { why };
}

function foldersOf(path: string): string[] {
  const parts = path.split('/');
  return Array.from({ length: Math.max(0, parts.length - 2) }, (_, at) => parts.slice(0, at + 2).join('/'));
}

function npmRunners(packageFile: string, names: readonly string[], at: Reading): string[] {
  const scripts = (JSON.parse(at.shell.read(packageFile)) as { scripts?: Record<string, string> }).scripts ?? {};
  const keys = Object.entries(scripts).filter(([, command]) => names.some((name) => command.includes(name))).map(([key]) => key);
  const runs = (file: string, key: string): boolean =>
    at.tests.includes(file) || !(SHELL_SCRIPT.test(file) || BATS.test(file) || CODE.test(file)) || npmRuns(file, at.shell.read(file), key);
  const runners = keys.flatMap((key) => [...new Set([...at.shell.referencing(`npm run ${key}`), ...at.shell.referencing(`'run', '${key}'`)])].filter((file) => runs(file, key)));
  return [...new Set(runners)].filter((file) => !NPM_SCRIPTS.test(file) && !ONLY_NAMES(file));
}

function readersReach(target: string, names: readonly string[], readers: readonly string[], at: Reading): Reached {
  const reached = new Set<string>();
  const helpers: string[] = [];
  const handling: string[] = [];
  const placedByConfig = new Set(at.shell.configured().flatMap(({ config, names: own }) => [config, ...own]));
  for (const reader of readers) {
    if (BATS.test(reader)) continue;
    if (at.tests.includes(reader)) {
      reached.add(reader);
      continue;
    }
    if (CODE.test(reader) && (placedByConfig.has(reader) || (!VITEST_FILE.test(reader) && (isMachinery(reader) || !at.byFile.has(reader))))) {
      const handles = seenByEveryTest(reader) || names.some((name) => codeRuns(reader, at.shell.read(reader), name));
      (handles ? handling : helpers).push(reader);
      continue;
    }
    let placed: Reached;
    if (SHELL_SCRIPT.test(reader)) placed = reachOf(reader, at, false);
    else if (NPM_SCRIPTS.test(reader)) placed = readersReach(target, names, npmRunners(reader, names, at), at);
    else if (seenByEveryTest(reader)) return { because: `${target}, which ${reader} runs, a file the coupler's plan cannot follow` };
    else if (at.byFile.has(reader)) placed = { tests: testsReaching(at.graph, at.byFile.get(reader)!.map((unit) => unit.id), at.tests) };
    else placed = reachOf(reader, at, false);
    if ('because' in placed) return placed;
    for (const test of placed.tests) reached.add(test);
  }
  if (helpers.length > 0) for (const test of throughTestCode(helpers, at).tests) reached.add(test);
  if (handling.length > 0) {
    const { tests, under } = throughTestCode(handling, at);
    for (const test of [...tests, ...under.flatMap((one) => one.tests)]) reached.add(test);
  }
  return { tests: [...reached] };
}

function reachOf(path: string, at: Reading, changed: boolean): Reached {
  if (at.seen.has(path)) return { tests: [] };
  at.seen.add(path);
  if (SHELL_SCRIPT.test(path)) {
    const { readers } = scriptReaders(path, at.shell.referencing, at.shell.read);
    if (readers.length === 0) return changed ? { because: `${path}, which no test runs` } : { tests: [] };
    return readersReach(path, [basenameOf(path)], readers, at);
  }
  if (LIVE_SUITE.test(path)) return { tests: at.shell.referencing(EVERY_LIVE_SUITE).filter((file) => at.tests.includes(file)) };
  const code = CODE.test(path);
  const fixture = IN_A_FIXTURE.exec(path)?.[1];
  const names = fixture ? [path, fixture] : code ? [path, basenameOf(path)] : [basenameOf(path), path, ...foldersOf(path)];
  const named = [...new Set([...names.flatMap((name) => at.shell.referencing(name)), ...(code ? at.shell.importers([path]) : [])])];
  return readersReach(path, names, named.filter((file) => file !== path && !ONLY_NAMES(file)), at);
}

function unitsByFile(graph: Graph): Map<string, Unit[]> {
  const byFile = new Map<string, Unit[]>();
  for (const unit of Object.values(graph.units)) byFile.set(unit.file, [...(byFile.get(unit.file) ?? []), unit]);
  return byFile;
}

export function rerunWithReaders(graph: Graph, change: Change, tests: readonly string[], shell: ShellReaders): Rerun {
  const changed = pathsOf(change);
  for (const { path, why } of COVERS_ITS_WORKSPACE) {
    const covering = changed.find((file) => path.test(file) && !IN_A_FIXTURE.test(file));
    if (covering) return { full: true, because: `${covering}, ${why}` };
  }
  const byFile = unitsByFile(graph);
  const runnable = new Set(tests);
  const machinery = changed.filter((path) => runnable.has(path) || (isMachinery(path) && !LIVE_SUITE.test(path)));
  const followed = changed.filter((path) => !machinery.includes(path) && (SHELL_SCRIPT.test(path) || (!UNREAD.test(path) && (!CODE.test(path) || !byFile.has(path)))));
  const apart = new Set([...machinery, ...followed]);
  const rest: Change = {
    whole: change.whole.filter((path) => !apart.has(path)),
    lines: Object.fromEntries(Object.entries(change.lines).filter(([path]) => !apart.has(path))),
    removedAfter: Object.fromEntries(Object.entries(change.removedAfter).filter(([path]) => !apart.has(path))),
  };
  const plan = testsToRerun(graph, rest, tests);
  if (plan.full) return plan;
  const at: Reading = { graph, tests, byFile, shell, seen: new Set() };
  const reached = new Set(plan.tests);
  for (const path of followed) {
    const placed = reachOf(path, at, true);
    if ('because' in placed) return { full: true, because: placed.because };
    for (const test of placed.tests) reached.add(test);
  }
  const why = new Map<string, Why[]>();
  const unreached: string[] = [];
  for (const path of machinery) {
    const placed = placeMachinery(path, change, at);
    if ('because' in placed) return { full: true, because: placed.because };
    if (placed.why.size === 0) unreached.push(path);
    for (const [test, own] of placed.why) {
      reached.add(test);
      why.set(test, [...(why.get(test) ?? []), ...own]);
    }
  }
  return { ...plan, tests: [...reached].sort(), ...(why.size > 0 ? { why: Object.fromEntries([...why].sort(([a], [b]) => a.localeCompare(b))) } : {}), ...(unreached.length > 0 ? { unreached } : {}) };
}

export type FilesToRerun = { full: true; because: string } | ({ full: false; files: string[]; of: number } & ReachedThrough);

export const filesToRerun = (plan: Rerun, of: number, failed: readonly string[]): FilesToRerun =>
  plan.full
    ? { full: true, because: `the coupler's plan runs every tier test file for ${plan.because}` }
    : { full: false, files: [...new Set([...plan.tests, ...plan.unheld, ...failed])].sort(), of, ...(plan.why ? { why: plan.why } : {}), ...(plan.unreached ? { unreached: plan.unreached } : {}) };

const SAID_BY = { itself: 'changed themselves', import: 'that import it', name: 'that name it' } as const;

export function reachedSaid({ why = {}, unreached = [] }: ReachedThrough): string[] {
  const counts = new Map<string, number>();
  for (const own of Object.values(why)) {
    for (const one of own) {
      const how = one.by === 'config' ? `run by the ${one.project} project of ${one.config}, under ${one.names.join(', ')}` : SAID_BY[one.by];
      const said = `${one.changed}: test files ${how}`;
      counts.set(said, (counts.get(said) ?? 0) + 1);
    }
  }
  return [...[...counts].map(([said, count]) => `  ${said}: ${count}`), ...unreached.map((file) => `  ${file}: no test file runs through it`)];
}

const callersKnown = new WeakMap<Graph, Map<string, string[]>>();

function callersIn(graph: Graph): Map<string, string[]> {
  const known = callersKnown.get(graph);
  if (known) return known;
  const callers = new Map<string, string[]>();
  for (const edge of graph.edges) {
    for (const to of edge.to) {
      const of = callers.get(to);
      if (of) of.push(edge.from);
      else callers.set(to, [edge.from]);
    }
  }
  callersKnown.set(graph, callers);
  return callers;
}

export function testsReaching(graph: Graph, from: readonly string[], tests: readonly string[]): string[] {
  const runnable = new Set(tests);
  const callers = callersIn(graph);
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

export interface TreeHistory { inHistory: InHistory; everHeld: (file: string) => boolean }

export function historyOf(root: string, paths: readonly string[]): TreeHistory {
  const held = new Map<string, Set<string>>();
  for (const line of git(root, ['log', '--raw', '--no-abbrev', '--no-renames', '--diff-merges=first-parent', '--format=', 'HEAD', '--', ...paths]).split('\n')) {
    const change = /^:\d+ \d+ [0-9a-f]+ ([0-9a-f]+) [A-Z]\t(.+)$/.exec(line);
    if (change) held.set(change[2]!, (held.get(change[2]!) ?? new Set()).add(change[1]!));
  }
  return { inHistory: (file, hash) => held.get(file)?.has(hash) ?? false, everHeld: (file) => held.has(file) };
}

export const historyIn = (root: string, paths: readonly string[]): InHistory => historyOf(root, paths).inHistory;

export function linesNowIn(root: string): LinesNow {
  const known = new Map<string, LineNow | undefined>();
  return (_file, was, now) => {
    const key = `${was} ${now}`;
    if (!known.has(key)) {
      const kept = git(root, ['cat-file', '--batch-check'], `${was}\n${now}\n`).split('\n').filter(Boolean);
      const both = kept.length === 2 && kept.every((line) => !line.endsWith(' missing'));
      known.set(key, both ? linesAcross(git(root, ['diff', '-U0', '--no-color', '--no-ext-diff', was, now])) : undefined);
    }
    return known.get(key);
  };
}

export const changeBetween = (root: string, base: string, head: string): Change =>
  changedLinesIn(git(root, ['diff', '-U0', '--no-color', '--no-ext-diff', base, head]));

const lines = (text: string): string[] => text.split('\n').filter(Boolean);

const notInGit = (root: string): string[] => lines(git(root, ['ls-files', '--others', '--exclude-standard']));

export interface ChangeSince { base: string; change: Change; gone: string[] }

export function changeSince(root: string, ref: string): ChangeSince {
  const base = git(root, ['merge-base', 'HEAD', ref]).trim();
  const named = (filter: string): string[] => lines(git(root, ['diff', '--name-only', '--no-renames', `--diff-filter=${filter}`, base]));
  const diff = changedLinesIn(git(root, ['diff', '-U0', '--no-color', '--no-ext-diff', '--no-renames', base]));
  const withLines = new Set(pathsOf(diff));
  const withoutLines = named('d').filter((path) => !withLines.has(path));
  return { base, change: { ...diff, whole: [...new Set([...diff.whole, ...withoutLines, ...notInGit(root)])].sort() }, gone: named('D') };
}

export function changeInCheckout(root: string): Change {
  const shipped = git(root, ['merge-base', 'HEAD', 'origin/main']).trim();
  const ancestry = spawnSync('git', ['merge-base', '--is-ancestor', JUDGED_FROM, shipped], { cwd: root, encoding: 'utf8' });
  if (ancestry.status !== 0 && ancestry.status !== 1) throw new Error(`git could not say whether ${JUDGED_FROM} is shipped: ${ancestry.stderr.trim()}`);
  const diff = changedLinesIn(git(root, ['diff', '-U0', '--no-color', '--no-ext-diff', changedBase({ shipped, startShipped: ancestry.status === 0 })]));
  return { whole: [...new Set([...diff.whole, ...notInGit(root)])], lines: diff.lines, removedAfter: diff.removedAfter };
}
