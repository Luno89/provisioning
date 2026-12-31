import { layerOf } from '../lib/owed.js';
import { isTest, type Graph, type Unit } from './graph.js';
import { callersIn, decidesPackages, everyPathOf, throughTestCode, unitsByFile, type Change, type Rerun, type ShellReaders, type Under } from './impact.js';
import { changedOutsideFunctions } from './module-change.js';
import type { RanIt } from './ran-it.js';
import type { SetupStarts } from './setups.js';
import type { LineSpan } from './v2.js';

export interface ExactAsked { graph: Graph; tests: readonly string[]; shell: ShellReaders; ran: RanIt; before: (file: string) => string; setups: SetupStarts }

export type Source = 'itself' | 'proofs' | 'graph';

export interface Piece { said: string; by?: Source; tests: string[] }

export interface Exact { pieces: Piece[]; smoked: string[][]; leftOut?: string[] }

const NAMED = 8;
const CODE = /\.(ts|tsx|mts|mjs|js|cjs)$/;

const plural = (count: number): string => (count === 1 ? '1 test file' : `${count} test files`);

export const named = (all: readonly string[]): string => `${all.slice(0, NAMED).join(', ')}${all.length > NAMED ? ` and ${all.length - NAMED} more` : ''}`;

const sorted = (tests: Iterable<string>): string[] => [...new Set(tests)].sort();

const piece = (by: Source, from: string, tests: Iterable<string>): Piece => {
  const all = sorted(tests);
  return { by, tests: all, said: `${from}: ${plural(all.length)}: ${named(all)}` };
};

const saying = (said: string): Piece => ({ said, tests: [] });

const functionsIn = (units: readonly Unit[]): Unit[] => units.filter((unit) => unit.name !== '(module)' && unit.ends !== undefined);

function innermost(functions: readonly Unit[], from: number, to = from): Unit | undefined {
  const length = (unit: Unit): number => unit.end - unit.start || unit.ends!.line - unit.line;
  return functions.filter((unit) => unit.line <= from && unit.ends!.line >= to).reduce<Unit | undefined>((best, unit) => (best === undefined || length(unit) < length(best) ? unit : best), undefined);
}

interface ChangedCode { functions: Unit[]; outside: boolean }

function changedCode(functions: readonly Unit[], file: string, change: Change): ChangedCode {
  if (change.whole.includes(file)) return { functions: [...functions], outside: false };
  const spots = [
    ...(change.lines[file] ?? []).flatMap(([from, to]) => Array.from({ length: to - from + 1 }, (_, at) => innermost(functions, from + at))),
    ...(change.removedAfter[file] ?? []).map((line) => innermost(functions, line, line + 1)),
  ];
  return { functions: [...new Set(spots.filter((unit) => unit !== undefined))], outside: spots.includes(undefined) };
}

interface Towards { tests: Set<string>; through: Set<string> }

function testsTowards(start: Unit, { graph, tests, shell, ran }: ExactAsked): Towards {
  const runnable = new Set(tests);
  const callers = callersIn(graph);
  const found: Towards = { tests: new Set(), through: new Set() };
  const passed: Unit[] = [start];
  const seen = new Set([start.id]);
  const waiting = [...(callers.get(start.id) ?? [])];
  for (let id = waiting.pop(); id !== undefined; id = waiting.pop()) {
    const unit = graph.units[id];
    if (seen.has(id) || unit === undefined) continue;
    seen.add(id);
    if (runnable.has(unit.file)) {
      found.tests.add(unit.file);
      continue;
    }
    const ranIt = [...(ran.functions.get(id) ?? [])].filter((test) => runnable.has(test));
    if (ranIt.length > 0) {
      found.through.add(unit.name);
      for (const test of ranIt) found.tests.add(test);
      continue;
    }
    passed.push(unit);
    waiting.push(...(callers.get(id) ?? []));
  }
  const lines: Record<string, LineSpan[]> = {};
  const whole = new Set<string>();
  for (const unit of passed) {
    if (unit.ends === undefined) whole.add(unit.file);
    else (lines[unit.file] ??= []).push([unit.line, unit.ends.line]);
  }
  const files = [...new Set(passed.map((unit) => unit.file))];
  const held = unitsByFile(graph);
  const importing = new Set(shell.importers(files, { whole: [...whole], lines, removedAfter: {} }));
  const naming = new Set(shell.naming([start.file]));
  for (const test of tests) if (naming.has(test) || (importing.has(test) && !held.has(test))) found.tests.add(test);
  return found;
}

interface Setup { under: Under[]; loaded: Under[]; direct: string[] }

function setupOf(file: string, change: Change, { tests, shell }: ExactAsked): Setup {
  if (!CODE.test(file)) return { under: [], loaded: [], direct: [] };
  const { tests: direct, under } = throughTestCode([file], { tests, shell }, change);
  return { under, loaded: under.filter(({ config, names }) => names.some((name) => config.loaded.includes(name))), direct };
}

const configsOf = (under: readonly Under[]): string => named(sorted(under.map(({ config }) => config.config)));

function smokedUnder(under: readonly Under[], { setups }: ExactAsked): { candidates: string[][]; unstarted: string[] } {
  const candidates: string[][] = [];
  const unstarted = new Set<string>();
  for (const { names, tests } of under) {
    const onlySome = names.every((name) => setups.optional.has(name));
    const starting = onlySome ? tests.filter((test) => setups.starts(test).some((name) => names.includes(name))) : tests;
    if (starting.length > 0) candidates.push(starting);
    else for (const name of names) unstarted.add(name);
  }
  return candidates.length > 0 ? { candidates, unstarted: [] } : { candidates, unstarted: sorted(unstarted) };
}

function setupSaid({ under, loaded }: Setup, candidates: readonly string[][]): Piece[] {
  if (loaded.length > 0) return [saying(`every test file under ${configsOf(loaded)} loads it, so no proof can say which it breaks`)];
  return candidates.length > 0 ? [saying(`the runs under ${configsOf(under)} go through it outside their test files, which no proof records`)] : [];
}

function fromGraph(tests: readonly string[], since: string, asked: ExactAsked): Exact {
  const whole = sorted(asked.tests.map(layerOf)).flatMap((layer) => {
    const inLayer = asked.tests.filter((test) => layerOf(test) === layer);
    return inLayer.length > 1 && inLayer.every((test) => tests.includes(test)) ? [{ layer, inLayer }] : [];
  });
  const left = new Set(whole.flatMap(({ inLayer }) => inLayer));
  const some = tests.filter((test) => !left.has(test));
  return {
    pieces: [
      ...(some.length > 0 ? [piece('graph', `from the code graph, since ${since}`, some)] : []),
      ...(whole.length > 0 ? [saying(`${since}, and the code graph names all ${whole.map(({ layer, inLayer }) => `${inLayer.length} ${layer}`).join(' and all ')} files, which are left to ship but for a smoke run`)] : []),
    ],
    smoked: whole.map(({ inLayer }) => inLayer),
    leftOut: [...left],
  };
}

const together = (...all: readonly Exact[]): Exact => ({ pieces: all.flatMap(({ pieces }) => pieces), smoked: all.flatMap(({ smoked }) => smoked), leftOut: all.flatMap(({ leftOut }) => leftOut ?? []) });

const NOTHING: Exact = { pieces: [], smoked: [] };

function ofFunctions(functions: readonly Unit[], setup: Setup, asked: ExactAsked): Exact {
  const runnable = new Set(asked.tests);
  const bySetup = (ran: ReadonlySet<string>): Set<string> => new Set(setup.loaded.flatMap(({ tests }) => {
    const proven = tests.filter((test) => asked.ran.proven.has(test));
    return proven.every((test) => ran.has(test)) ? proven : [];
  }));
  const proven: Unit[] = [];
  const unproven: Unit[] = [];
  const unreached: Unit[] = [];
  const bySetups: Unit[] = [];
  const calling = new Set<string>();
  const ran = new Set<string>();
  const reached: Towards = { tests: new Set(), through: new Set() };
  for (const unit of functions) {
    const ranIt = new Set([...(asked.ran.functions.get(unit.id) ?? [])].filter((test) => runnable.has(test)));
    if (ranIt.size > 0) {
      const every = bySetup(ranIt);
      const own = [...ranIt].filter((test) => !every.has(test));
      if (every.size > 0) {
        bySetups.push(unit);
        for (const id of callersIn(asked.graph).get(unit.id) ?? []) if (runnable.has(asked.graph.units[id]?.file ?? '')) calling.add(asked.graph.units[id]!.file);
      }
      if (own.length > 0) proven.push(unit);
      for (const test of own) ran.add(test);
      continue;
    }
    const towards = testsTowards(unit, asked);
    (towards.tests.size > 0 ? unproven : unreached).push(unit);
    for (const test of towards.tests) reached.tests.add(test);
    for (const name of towards.through) reached.through.add(name);
  }
  const names = (units: readonly Unit[]): string => named(sorted(units.map((unit) => unit.name)));
  const upTo = reached.through.size > 0 ? `, up to ${named(sorted(reached.through))}, whose kept proofs say who runs ${reached.through.size === 1 ? 'it' : 'them'}` : '';
  return together(
    ran.size > 0 ? { pieces: [piece('proofs', `from kept proofs that ran ${names(proven)}`, ran)], smoked: [] } : NOTHING,
    calling.size > 0 ? { pieces: [piece('graph', `from the code graph, the test files that call ${names(bySetups)} themselves`, calling)], smoked: [] } : NOTHING,
    unproven.length > 0 ? fromGraph(sorted(reached.tests), `no kept proof ran ${names(unproven)}${upTo}`, asked) : NOTHING,
    unreached.length > 0 ? { pieces: [saying(`no kept proof ran ${names(unreached)}, and no test file reaches ${unreached.length === 1 ? 'it' : 'them'}`)], smoked: [] } : NOTHING,
  );
}

function ofFile(file: string, ranHow: string, notRan: string, setup: Setup, graphPlan: Rerun, asked: ExactAsked): Exact {
  const throughSetup = new Set(setup.loaded.flatMap(({ tests }) => tests));
  const ran = asked.tests.filter((test) => !throughSetup.has(test) && asked.ran.files.get(file)?.has(test));
  const byProofs: Exact = ran.length > 0 ? { pieces: [piece('proofs', `from kept proofs that ${ranHow}`, ran)], smoked: [] } : NOTHING;
  if (setup.under.length > 0) {
    if (ran.length > 0 && setup.loaded.length === 0) return byProofs;
    const { unstarted } = smokedUnder(setup.under, asked);
    if (setup.direct.length > 0) return together(byProofs, { pieces: [piece('graph', 'from the code graph, the test files that use it themselves', setup.direct)], smoked: [] });
    return unstarted.length > 0 && ran.length === 0 ? { pieces: [saying(`${notRan}, no test file uses it itself, and no test file starts ${named(unstarted)}`)], smoked: [] } : byProofs;
  }
  if (ran.length > 0) return byProofs;
  if (graphPlan.full) return { pieces: [saying(`no kept proof ran it and the code graph cannot narrow it (${graphPlan.because}), so what it breaks is left to ship`)], smoked: [] };
  return graphPlan.tests.length > 0 ? fromGraph(graphPlan.tests, notRan, asked) : NOTHING;
}

const NOT_RAN = 'no kept proof ran any of it';

function ofProduct(file: string, units: readonly Unit[], change: Change, setup: Setup, graphPlan: Rerun, asked: ExactAsked): Exact | undefined {
  const functions = functionsIn(units);
  const changed = changedCode(functions, file, change);
  const { uses, loads } = changed.outside ? changedOutsideFunctions(file, asked.before(file), asked.shell.read(file)) : { uses: [], loads: false };
  const using = uses.map((line) => innermost(functions, line));
  const own = [...new Set([...changed.functions, ...using.filter((unit) => unit !== undefined)])];
  const onLoad = loads || using.includes(undefined) || (change.whole.includes(file) && functions.length === 0);
  if (own.length === 0 && !onLoad) return undefined;
  return together(
    ofFunctions(own, setup, asked),
    onLoad ? ofFile(file, 'loaded it, since what it makes on load changed', 'no kept proof loaded it', setup, graphPlan, asked) : NOTHING,
  );
}

export function exactFor(file: string, change: Change, graphPlan: Rerun, asked: ExactAsked): Exact {
  if (everyPathOf(change).every((path) => path !== file)) throw new Error(`${file} is not in the change it is planned for`);
  if (change.gone?.includes(file)) {
    const { pieces, ...rest } = ofFile(file, 'ran it', 'no kept proof ran it', { under: [], loaded: [], direct: [] }, graphPlan, asked);
    const said = pieces.length > 0 ? pieces : [saying('no kept proof ran it, and no test file reaches what still names it')];
    return { pieces: said.map((one) => ({ ...one, said: `gone, ${one.said}` })), ...rest };
  }
  if (decidesPackages(file, change)) {
    const run = graphPlan.full ? [...asked.tests] : graphPlan.tests;
    const who = graphPlan.full ? 'every test file runs' : `${plural(run.length)} ${run.length === 1 ? 'runs' : 'run'}`;
    return run.length === 0 ? NOTHING : { pieces: [saying(`${who} with it, so no proof can say which it breaks`)], smoked: [run] };
  }
  const setup = setupOf(file, change, asked);
  const units = (unitsByFile(asked.graph).get(file) ?? []).filter((unit) => !unit.inTest);
  const found = units.length > 0 && !isTest(file) ? ofProduct(file, units, change, setup, graphPlan, asked) : ofFile(file, 'ran any of it', NOT_RAN, setup, graphPlan, asked);
  if (!found) return { pieces: [saying('only lines that run nothing by themselves changed')], smoked: [] };
  const { candidates } = smokedUnder(setup.under, asked);
  return together({ pieces: setupSaid(setup, candidates), smoked: candidates }, found);
}
