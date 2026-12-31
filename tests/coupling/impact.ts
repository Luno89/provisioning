import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import type { RanRange } from './collect.js';
import { isTest, type Graph, type Unit } from './graph.js';
import { linesAcross, type InHistory, type LineNow, type LinesNow } from './proofs.js';
import type { Configured } from './test-configs.js';
import { LIVE_SUITE, ONLY_NAMES, readByGather, scriptReaders, SHELL_SCRIPT } from '../lib/gates.js';
import { codeRuns, npmRuns } from '../lib/script-runs.js';
import { runsFrom } from '../lib/tdd-gate.js';
import { projectOfTest } from '../tiers/projects.js';
import { changedBase, changedLinesIn, JUDGED_FROM, type LineSpan } from './v2.js';
import { WORKSPACES } from './workspaces.js';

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

export interface Change {
  whole: readonly string[];
  lines: Readonly<Record<string, readonly LineSpan[]>>;
  removedAfter: Readonly<Record<string, readonly number[]>>;
  gone?: readonly string[];
  scripts?: Readonly<Record<string, readonly string[]>>;
}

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

export const everyPathOf = (change: Change): string[] => [...pathsOf(change), ...(change.gone ?? [])];

export function gatherChange(change: Change): Change {
  const read = new Set(readByGather(pathsOf(change)));
  return {
    whole: change.whole.filter((path) => read.has(path)),
    lines: Object.fromEntries(Object.entries(change.lines).filter(([path]) => read.has(path))),
    removedAfter: Object.fromEntries(Object.entries(change.removedAfter).filter(([path]) => read.has(path))),
    ...(change.gone ? { gone: readByGather(change.gone) } : {}),
    ...(change.scripts ? { scripts: change.scripts } : {}),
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

export interface ShellReaders { referencing: (literal: string) => readonly string[]; read: (file: string) => string; importers: (helpers: readonly string[], change?: Change) => readonly string[]; naming: (files: readonly string[]) => readonly string[]; using: (files: readonly string[], change?: Change) => Change; configured: () => readonly Configured[] }

const BATS = /\.bats$/;
const SHELL_FILE = /\.(sh|bats)$/;
const NPM_SCRIPTS = /(^|\/)package\.json$/;
const EVERY_LIVE_SUITE = "'-live.ts'";

type Reached = { tests: string[] } | { because: string };

interface Reading { graph: Graph; tests: readonly string[]; unheld: ReadonlySet<string>; byFile: ReadonlyMap<string, Unit[]>; shell: ShellReaders; seen: Set<string> }

const basenameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

export const seenByEveryTest = (path: string): boolean => SEEN_BY_EVERY_TEST.some((pattern) => pattern.test(path));

const VITEST_FILE = /(^|\/)vitest\.[^/]*\.ts$/;
const PRODUCT_CODE = /^(apps|packages)\/.*\.(ts|tsx|mts|mjs|js|cjs)$/;
const TEST_WORLDS = /^packages\/environments\//;
const IN_A_FIXTURE = /(?:^|\/)(fixture[^/]*)\//;
const isMachinery = (path: string): boolean => CODE.test(path) && (isTest(path) || VITEST_FILE.test(path) || TEST_WORLDS.test(path));

const COVERS_EVERY_WORKSPACE: ReadonlyArray<{ path: RegExp; why: string }> = [
  { path: /(^|\/)package\.json$/, why: 'which decides the packages every workspace runs with, and no import says which' },
  { path: /^package-lock\.json$/, why: 'which decides the version of every package every workspace runs with, and no import says which' },
  { path: /(^|\/)tsconfig[^/]*\.json$/, why: 'which decides how the code of every workspace is resolved, and no import says which' },
];
const OF_A_WORKSPACE = /^((?:apps|packages)\/[^/]+)\/(?:package|tsconfig[^/]*)\.json$/;

const THROUGH_NAMED = 4;

interface Manifest { name?: string; scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string>; peerDependencies?: Record<string, string>; optionalDependencies?: Record<string, string> }

export function onlyScriptsChanged(before: string, after: string): string[] | undefined {
  const [{ scripts: was = {}, ...restBefore }, { scripts: now = {}, ...restAfter }] = [JSON.parse(before) as Manifest, JSON.parse(after) as Manifest];
  if (JSON.stringify(restBefore) !== JSON.stringify(restAfter)) return undefined;
  return [...new Set([...Object.keys(was), ...Object.keys(now)])].filter((key) => was[key] !== now[key]).sort();
}

function dependingOn(folder: string, read: ShellReaders['read']): Set<string> {
  const manifests = [...new Set([folder, ...WORKSPACES.map((workspace) => workspace.folder)])].map((at) => ({ at, manifest: JSON.parse(read(`${at}/package.json`)) as Manifest }));
  const needs = ({ dependencies, devDependencies, peerDependencies, optionalDependencies }: Manifest): string[] => Object.keys({ ...dependencies, ...devDependencies, ...peerDependencies, ...optionalDependencies });
  const found = new Set([folder]);
  for (const at of found) {
    const name = manifests.find((one) => one.at === at)!.manifest.name;
    if (name !== undefined) for (const one of manifests) if (needs(one.manifest).includes(name)) found.add(one.at);
  }
  return found;
}

const coveringOf = (path: string): { why: string } | undefined => (IN_A_FIXTURE.test(path) ? undefined : COVERS_EVERY_WORKSPACE.find((one) => one.path.test(path)));

export const decidesPackages = (path: string, change: Change): boolean => coveringOf(path) !== undefined && change.scripts?.[path] === undefined;

function placeCovering(path: string, change: Change, at: Reading): Reached | undefined {
  const covering = coveringOf(path);
  if (!covering) return undefined;
  const scripts = change.scripts?.[path];
  if (scripts) return readersReach(path, scripts, runnersOf(scripts, at), at);
  const folder = OF_A_WORKSPACE.exec(path)?.[1];
  if (folder === undefined) return { because: `${path}, ${covering.why}` };
  const folders = dependingOn(folder, at.shell.read);
  const own = at.tests.filter((test) => folders.has(runsFrom(test).workspace));
  return own.length === at.tests.length ? { because: `${path}, which every workspace depends on` } : { tests: own };
}

function testsThrough(units: readonly string[], changed: Change | undefined, at: Reading): string[] {
  const reaching = [...unitsReaching(at.graph, units)].flatMap((id) => at.graph.units[id] ?? []);
  const lines: Record<string, LineSpan[]> = Object.fromEntries(Object.entries(changed?.lines ?? {}).map(([file, spans]) => [file, [...spans]]));
  const whole = new Set(changed?.whole ?? []);
  const own = new Set(changed ? units : []);
  for (const unit of reaching) {
    if (own.has(unit.id)) continue;
    if (unit.name === '(module)' || unit.ends === undefined) whole.add(unit.file);
    else (lines[unit.file] ??= []).push([unit.line, unit.ends.line]);
  }
  const reached: Change = { whole: [...whole], lines, removedAfter: changed?.removedAfter ?? {} };
  const held = new Set(reaching.map((unit) => unit.file));
  const importing = new Set(at.unheld.size > 0 ? at.shell.importers(pathsOf(reached), reached) : []);
  const naming = new Set(at.shell.naming(pathsOf(reached)));
  return at.tests.filter((test) => naming.has(test) || (at.unheld.has(test) ? importing.has(test) : held.has(test)));
}

const unitsOf = (files: readonly string[], change: Change, at: Reading): string[] => files.flatMap((file) => changedUnitsIn(at.byFile.get(file) ?? [], file, change).map((unit) => unit.id));

function placeOutsideGraph(path: string, change: Change, at: Reading): string[] {
  const using = at.shell.using([path], change);
  const importing = at.shell.importers([path], change);
  return [...at.tests.filter((test) => importing.includes(test)), ...testsThrough(unitsOf(pathsOf(using), using, at), undefined, at)];
}

function goneNames(path: string): string[] {
  const base = basenameOf(path);
  if (!CODE.test(path)) return [path, base];
  const stem = path.replace(CODE, '');
  const imported = stem.endsWith('/index') ? [`${basenameOf(stem.slice(0, -'/index'.length))}/index`, basenameOf(stem.slice(0, -'/index'.length))] : [basenameOf(stem)];
  return [path, ...imported.flatMap((name) => [`/${name}.js'`, `/${name}.ts'`, `/${name}'`])];
}

const IMPORTED = /'(\.{1,2}\/[^'\n]*)'/g;
const importing = (from: string, text: string, path: string): boolean => {
  const stem = path.replace(CODE, '');
  return [...text.matchAll(IMPORTED)].some(([, specifier]) => {
    const at = normalize(join(dirname(from), specifier!)).replace(CODE, '');
    return at === stem || `${at}/index` === stem;
  });
};

function placeGone(path: string, at: Reading): Reached {
  if (UNREAD.test(path)) return { tests: [] };
  if (!IN_A_FIXTURE.test(path) && (VITEST_FILE.test(path) || COVERS_EVERY_WORKSPACE.some((one) => one.path.test(path)))) return { because: `${path}, which is gone, and what ran under it cannot be known` };
  if (SHELL_SCRIPT.test(path)) return reachOf(path, at, false);
  const names = goneNames(path);
  const readers = [...new Set(names.flatMap((name) => at.shell.referencing(name)))].filter((file) => file !== path && !ONLY_NAMES(file));
  const still = CODE.test(path) ? readers.filter((file) => { const text = at.shell.read(file); return text.includes(path) || importing(file, text, path); }) : readers;
  return readersReach(path, names, still, at);
}

export interface Under { config: Configured; names: string[]; tests: string[] }

type TestCodeReading = Pick<Reading, 'tests' | 'shell'>;

function runUnder(reached: readonly string[], at: TestCodeReading): Under[] {
  const files = new Set(reached);
  return at.shell.configured().flatMap((config): Under[] => {
    const names = [...new Set([config.config, ...config.names])].filter((name) => files.has(name)).sort();
    return names.length === 0 ? [] : [{ config, names, tests: at.tests.filter((test) => projectOfTest(test) === config.project && runsFrom(test).workspace === config.workspace) }];
  });
}

export function throughTestCode(files: readonly string[], at: TestCodeReading, change?: Change): { tests: string[]; under: Under[] } {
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
  return runnersOf(Object.entries(scripts).filter(([, command]) => names.some((name) => command.includes(name))).map(([key]) => key), at);
}

function runnersOf(keys: readonly string[], at: Reading): string[] {
  const runs = (file: string, key: string): boolean =>
    at.tests.includes(file) || !(SHELL_FILE.test(file) || CODE.test(file)) || npmRuns(file, at.shell.read(file), key);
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
    else if (at.byFile.has(reader)) placed = { tests: testsThrough(at.byFile.get(reader)!.map((unit) => unit.id), undefined, at) };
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

const filesKnown = new WeakMap<Graph, Map<string, Unit[]>>();

export function unitsByFile(graph: Graph): Map<string, Unit[]> {
  const known = filesKnown.get(graph);
  if (known) return known;
  const byFile = new Map<string, Unit[]>();
  for (const unit of Object.values(graph.units)) {
    const own = byFile.get(unit.file);
    if (own) own.push(unit);
    else byFile.set(unit.file, [unit]);
  }
  filesKnown.set(graph, byFile);
  return byFile;
}

export function rerunWithReaders(graph: Graph, change: Change, tests: readonly string[], shell: ShellReaders): Rerun {
  const byFile = unitsByFile(graph);
  const at: Reading = { graph, tests, unheld: new Set(tests.filter((test) => !byFile.has(test))), byFile, shell, seen: new Set() };
  const reached = new Set<string>();
  const covering = new Set<string>();
  for (const path of everyPathOf(change)) {
    const placed = change.gone?.includes(path) ? placeGone(path, at) : placeCovering(path, change, at);
    if (!placed) continue;
    if ('because' in placed) return { full: true, because: placed.because };
    covering.add(path);
    for (const test of placed.tests) reached.add(test);
  }
  const changed = pathsOf(change).filter((path) => !covering.has(path));
  const runnable = new Set(tests);
  const machinery = changed.filter((path) => runnable.has(path) || (isMachinery(path) && !LIVE_SUITE.test(path)));
  const outside = changed.filter((path) => !machinery.includes(path) && PRODUCT_CODE.test(path) && !byFile.has(path));
  const followed = changed.filter((path) => !machinery.includes(path) && !outside.includes(path) && (SHELL_SCRIPT.test(path) || (!UNREAD.test(path) && (!CODE.test(path) || !byFile.has(path)))));
  const apart = new Set([...covering, ...machinery, ...outside, ...followed]);
  const rest: Change = {
    whole: change.whole.filter((path) => !apart.has(path)),
    lines: Object.fromEntries(Object.entries(change.lines).filter(([path]) => !apart.has(path))),
    removedAfter: Object.fromEntries(Object.entries(change.removedAfter).filter(([path]) => !apart.has(path))),
  };
  const plan = testsToRerun(graph, rest, tests);
  if (plan.full) return plan;
  for (const test of plan.tests) reached.add(test);
  const inGraph = pathsOf(rest).filter((path) => byFile.has(path));
  if (inGraph.length > 0) for (const test of testsThrough(unitsOf(inGraph, rest, at), rest, at)) reached.add(test);
  for (const path of outside) for (const test of placeOutsideGraph(path, change, at)) reached.add(test);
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
  return { full: false, tests: [...reached].sort(), unheld: [], ...(why.size > 0 ? { why: Object.fromEntries([...why].sort(([a], [b]) => a.localeCompare(b))) } : {}), ...(unreached.length > 0 ? { unreached } : {}) };
}

export type FilesToRerun = { full: true; because: string } | ({ full: false; files: string[]; of: number; wholeCheckout?: string[] } & ReachedThrough);

export const filesToRerun = (plan: Rerun, of: number, failed: readonly string[]): FilesToRerun =>
  plan.full
    ? { full: true, because: `the coupler's plan runs every tier test file for ${plan.because}` }
    : { full: false, files: [...new Set([...plan.tests, ...plan.unheld, ...failed])].sort(), of, ...(plan.why ? { why: plan.why } : {}), ...(plan.unreached ? { unreached: plan.unreached } : {}) };

const SAID_BY = { itself: 'changed themselves', import: 'that import it', name: 'that name it' } as const;

export function reachedSaid({ why = {}, unreached = [], wholeCheckout = [] }: ReachedThrough & { wholeCheckout?: readonly string[] }): string[] {
  const counts = new Map<string, number>();
  for (const own of Object.values(why)) {
    for (const one of own) {
      const how = one.by === 'config' ? `run by the ${one.project} project of ${one.config}, under ${one.names.join(', ')}` : SAID_BY[one.by];
      const said = `${one.changed}: test files ${how}`;
      counts.set(said, (counts.get(said) ?? 0) + 1);
    }
  }
  return [
    ...[...counts].map(([said, count]) => `  ${said}: ${count}`),
    ...unreached.map((file) => `  ${file}: no test file runs through it`),
    ...(wholeCheckout.length > 0 ? [`  ${wholeCheckout.length} test files read the whole checkout, so any change runs them`] : []),
  ];
}

const callersKnown = new WeakMap<Graph, Map<string, string[]>>();

export function callersIn(graph: Graph): Map<string, string[]> {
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
  const files = [...unitsReaching(graph, from)].flatMap((id) => graph.units[id]?.file ?? []);
  return [...new Set(files.filter((file) => runnable.has(file)))].sort();
}

export function unitsReaching(graph: Graph, from: readonly string[]): Set<string> {
  const callers = callersIn(graph);
  const seen = new Set<string>();
  const waiting = [...from];
  for (let next = waiting.pop(); next !== undefined; next = waiting.pop()) {
    if (seen.has(next)) continue;
    seen.add(next);
    waiting.push(...(callers.get(next) ?? []));
  }
  return seen;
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

const lines = (text: string): string[] => text.split('\n').filter(Boolean);

const notInGit = (root: string): string[] => lines(git(root, ['ls-files', '--others', '--exclude-standard']));

function scriptsChanged(root: string, edited: readonly string[], base: string, head: string | undefined): Record<string, string[]> {
  return Object.fromEntries(edited.filter((path) => NPM_SCRIPTS.test(path) && !IN_A_FIXTURE.test(path)).flatMap((path): Array<[string, string[]]> => {
    const now = head === undefined ? readFileSync(join(root, path), 'utf8') : git(root, ['show', `${head}:${path}`]);
    const scripts = onlyScriptsChanged(git(root, ['show', `${base}:${path}`]), now);
    return scripts ? [[path, scripts]] : [];
  }));
}

function changeFrom(root: string, base: string, head?: string): Change {
  const range = head === undefined ? [base] : [base, head];
  const named = (filter: string): string[] => lines(git(root, ['diff', '--name-only', '--no-renames', `--diff-filter=${filter}`, ...range]));
  const diff = changedLinesIn(git(root, ['diff', '-U0', '--no-color', '--no-ext-diff', '--no-renames', ...range]));
  const withLines = new Set(pathsOf(diff));
  const withoutLines = named('d').filter((path) => !withLines.has(path));
  const whole = [...new Set([...diff.whole, ...withoutLines, ...(head === undefined ? notInGit(root) : [])])].sort();
  const gone = named('D').filter((path) => !whole.includes(path));
  const scripts = scriptsChanged(root, [...withLines].filter((path) => !whole.includes(path)), base, head);
  return { ...diff, whole, ...(gone.length > 0 ? { gone } : {}), ...(Object.keys(scripts).length > 0 ? { scripts } : {}) };
}

export const changeBetween = (root: string, base: string, head: string): Change => changeFrom(root, base, head);

export interface ChangeSince { base: string; change: Change }

export function changeSince(root: string, ref: string): ChangeSince {
  const base = git(root, ['merge-base', 'HEAD', ref]).trim();
  return { base, change: changeFrom(root, base) };
}

function shippedBase(root: string): string {
  const shipped = git(root, ['merge-base', 'HEAD', 'origin/main']).trim();
  const ancestry = spawnSync('git', ['merge-base', '--is-ancestor', JUDGED_FROM, shipped], { cwd: root, encoding: 'utf8' });
  if (ancestry.status !== 0 && ancestry.status !== 1) throw new Error(`git could not say whether ${JUDGED_FROM} is shipped: ${ancestry.stderr.trim()}`);
  return changedBase({ shipped, startShipped: ancestry.status === 0 });
}

export const changeSinceShipped = (root: string): Change => changeFrom(root, shippedBase(root));

export function changeInCheckout(root: string): Change {
  const diff = changedLinesIn(git(root, ['diff', '-U0', '--no-color', '--no-ext-diff', shippedBase(root)]));
  return { whole: [...new Set([...diff.whole, ...notInGit(root)])], lines: diff.lines, removedAfter: diff.removedAfter };
}
