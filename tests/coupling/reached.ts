import type { Blocked, CodeUnit } from '@koala/coupling';
import type { SuiteReached } from '../lib/gate-since.js';
import { scriptReaders, SHELL_SCRIPT } from '../lib/gates.js';
import { aloneCommands, layerOf, ownTestsOf } from '../lib/owed.js';
import { LAYER_BUDGET, type Tier } from '../lib/timings.js';
import { exactFor, named, type Source as ExactSource } from './exact.js';
import type { Graph } from './graph.js';
import { everyPathOf, gatherChange, rerunWithReaders, testsReaching, type Change, type ShellReaders } from './impact.js';
import type { Refusals } from './judging.js';
import type { RanIt } from './ran-it.js';
import type { SetupStarts } from './setups.js';

export const USAGE = 'npm run test:reached -- [--since <ref>]';

const LAYERS = Object.keys(LAYER_BUDGET) as Tier[];
const BATS = /\.bats$/;

export interface ReachedAsked {
  graph: Graph;
  change: Change;
  planned: readonly string[];
  tierFiles: readonly string[];
  shell: ShellReaders;
  suites: readonly SuiteReached[];
  wholeCheckout: readonly string[];
  ran: RanIt;
  before: (file: string) => string;
  setups: SetupStarts;
  usual: (test: string) => number | undefined;
}

type Source = ExactSource | 'smoke';

const STRONGEST: readonly Source[] = ['itself', 'proofs', 'graph', 'smoke'];
const FROM: Record<Source, string> = { itself: 'changed or run by itself', proofs: 'from kept proofs', graph: 'from the code graph', smoke: 'as a smoke run' };

export interface LayerReached { layer: Tier; files: string[]; of: number; from: { by: Source; count: number }[] }

export interface ReachedPlan {
  placed: { file: string; said: string[]; tests: string[] }[];
  layers: LayerReached[];
  smoke: string[];
  leftOut: string[];
  beyond: { layer: Tier; count: number }[];
  suites: readonly SuiteReached[];
  leftToShip: string[];
}

export function sinceAsked(args: readonly string[]): { ref: string } | { refused: string } {
  if (args.length === 0) return { ref: 'main' };
  const [flag, ref, ...more] = args;
  return flag === '--since' && ref && more.length === 0 ? { ref } : { refused: USAGE };
}

function onlyOf(change: Change, file: string): Change {
  const at = <T>(all: Readonly<Record<string, T>>): Record<string, T> => (all[file] === undefined ? {} : { [file]: all[file] });
  return {
    whole: change.whole.filter((path) => path === file), lines: at(change.lines), removedAfter: at(change.removedAfter),
    ...(change.gone?.includes(file) ? { gone: [file] } : {}), ...(change.scripts?.[file] ? { scripts: at(change.scripts) } : {}),
  };
}

function runsByItself(file: string, { shell, tierFiles }: ReachedAsked): string[] {
  const inBats = SHELL_SCRIPT.test(file) && scriptReaders(file, shell.referencing, shell.read).readers.some((reader) => BATS.test(reader));
  const own = inBats || BATS.test(file) ? ownTestsOf(['.bats'], () => true) : [file];
  return own.filter((one) => tierFiles.includes(one));
}

function quickestOf(tests: readonly string[], usual: ReachedAsked['usual']): string {
  const seconds = (test: string): number => usual(test) ?? Infinity;
  return tests.reduce((best, test) => (seconds(test) < seconds(best) || (seconds(test) === seconds(best) && test < best) ? test : best));
}

function smokeFor(smoked: ReadonlyArray<readonly string[]>, running: ReadonlyMap<string, Source>, usual: ReachedAsked['usual']): string[] {
  return LAYERS.flatMap((layer) => {
    const inLayer = smoked.flat().filter((test) => layerOf(test) === layer);
    return inLayer.length === 0 || inLayer.some((test) => running.has(test)) ? [] : [quickestOf(inLayer, usual)];
  });
}

export function planReached(asked: ReachedAsked): ReachedPlan {
  const { graph, change, planned, tierFiles, shell } = asked;
  const all = [...new Set([...tierFiles, ...planned])].sort();
  const placed: ReachedPlan['placed'] = [];
  const smoked: string[][][] = [];
  const leftOut = new Set<string>();
  const inGraph = new Set<string>();
  const running = new Map<string, Source>();
  const run = (test: string, by: Source): void => {
    const known = running.get(test);
    if (known === undefined || STRONGEST.indexOf(by) < STRONGEST.indexOf(known)) running.set(test, by);
  };
  for (const file of everyPathOf(change)) {
    const read = gatherChange(onlyOf(change, file));
    if (everyPathOf(read).length === 0) {
      placed.push({ file, said: ['read by no tier test file'], tests: [] });
      continue;
    }
    const plan = rerunWithReaders(graph, read, planned, shell);
    for (const test of plan.full ? all : plan.tests) inGraph.add(test);
    const itself = runsByItself(file, asked);
    for (const test of itself) run(test, 'itself');
    const own = [...itself];
    const said = itself.length === 0 ? [] : [itself.includes(file) ? 'a test file, which runs itself' : `run by ${named(itself)}`];
    if (!all.includes(file) && !BATS.test(file)) {
      const exact = exactFor(file, read, plan, { graph, tests: all, shell, ran: asked.ran, before: asked.before, setups: asked.setups });
      smoked.push(exact.smoked);
      for (const test of exact.leftOut ?? []) leftOut.add(test);
      for (const { by, tests } of exact.pieces) if (by !== undefined) for (const test of tests) run(test, by);
      said.push(...exact.pieces.map((piece) => piece.said));
      own.push(...exact.pieces.flatMap((piece) => piece.tests));
    }
    placed.push({ file, said: said.length > 0 ? said : ['no kept proof ran it, and no test file reaches it'], tests: own });
  }
  const smoke = new Set<string>();
  for (const one of smoked) for (const test of smokeFor(one, running, asked.usual)) {
    run(test, 'smoke');
    smoke.add(test);
  }
  const layers: LayerReached[] = [];
  const beyond: ReachedPlan['beyond'] = [];
  for (const layer of LAYERS) {
    const inLayer = all.filter((file) => layerOf(file) === layer);
    const mine = inLayer.filter((file) => running.has(file));
    const more = inLayer.filter((file) => inGraph.has(file) && !running.has(file)).length;
    if (mine.length > 0) layers.push({ layer, files: mine, of: inLayer.length, from: STRONGEST.flatMap((by) => { const count = mine.filter((file) => running.get(file) === by).length; return count > 0 ? [{ by, count }] : []; }) });
    if (more > 0) beyond.push({ layer, count: more });
  }
  return { placed, layers, smoke: [...smoke], leftOut: [...leftOut].filter((test) => !running.has(test)).sort(), beyond, suites: asked.suites, leftToShip: asked.wholeCheckout.filter((test) => !running.has(test)) };
}

function suitesSaid(suites: readonly SuiteReached[]): string[] {
  if (suites.length === 0) return ['no live or VM suite is reached'];
  const unproven = suites.filter(({ noProof }) => noProof !== undefined).map(({ suite }) => suite);
  return [
    'live and VM suites that reach the change, the soak\'s, not run here:',
    ...suites.map(({ suite, because }) => `  ${suite}: ${because}`),
    ...(unproven.length === 0 ? [] : [`  ${unproven.join(', ')} ${unproven.length === 1 ? 'is' : 'are'} named because no kept proof says what ${unproven.length === 1 ? 'it runs, not because it is' : 'they run, not because they are'} known to run the change; npm run soak, which the owner asks for, keeps the proof of a suite it can measure`]),
  ];
}

export function reachedSaid(plan: ReachedPlan, since: string): string[] {
  return [
    `${plan.placed.length === 1 ? '1 file' : `${plan.placed.length} files`} changed since ${since}`,
    ...plan.placed.flatMap(({ file, said }) => said.map((one) => `  ${file}: ${one}`)),
    ...(plan.layers.length === 0 ? ['no tier test file runs'] : ['what runs, each layer once the one before it passed:']),
    ...plan.layers.map(({ layer, files: own, of, from }) => `  ${layer}: ${own.length} of ${of} files (${from.map(({ by, count }) => `${count} ${FROM[by]}`).join(', ')})`),
    ...(plan.smoke.length === 0 ? [] : [`a smoke run, not proof, one file of each layer that runs with a changed setup and has no other file here: ${plan.smoke.join(', ')}`]),
    ...(plan.beyond.length === 0 ? [] : [`the code graph could reach ${plan.beyond.map(({ layer, count }) => `${count} ${layer}`).join(', ')} files more, left to ship`]),
    ...(plan.leftToShip.length === 0 ? [] : [plan.leftToShip.length === 1 ? '1 test file reads the whole checkout and is left to ship' : `${plan.leftToShip.length} test files read the whole checkout and are left to ship`]),
    ...suitesSaid(plan.suites),
    'the coupler judges the changed functions before the first layer and after each one, by the rules ship\'s coupling step refuses by, and the run stops at the first refusal no test still to run could clear',
  ];
}

export function couldRun(plan: ReachedPlan, graph: Graph, toRun: readonly string[]): (unit: Pick<CodeUnit, 'id' | 'file'>) => string[] {
  const changedTests = new Set(plan.placed.filter(({ file, tests }) => tests.includes(file)).map(({ file }) => file));
  return ({ id, file }) => {
    const known = new Set([...plan.placed.filter((one) => one.file === file).flatMap((one) => one.tests), ...testsReaching(graph, [id], [...toRun, ...plan.layers.flatMap((layer) => layer.files)])]);
    return known.size === 0 ? [...toRun] : toRun.filter((test) => known.has(test) || changedTests.has(test));
  };
}

export interface ReachedWorld {
  files: (layer: Tier, files: readonly string[]) => Promise<boolean>;
  failed: () => string[];
  judge: (toRun: readonly string[]) => Refusals;
  say: (line: string) => void;
}

const refusedSaid = ({ file, line, name, reason, clears }: Blocked): string[] => [`  ${file}:${line} ${name}: ${reason}`, `    cleared by ${clears}`];

const changedFunctions = (count: number): string => `${count} changed ${count === 1 ? 'function' : 'functions'}`;

export async function runReached(plan: ReachedPlan, world: ReachedWorld): Promise<number> {
  const refused = (before: number): { stop: boolean; judged: number } => {
    const left = plan.layers.slice(before);
    const { judged, blocking, certain } = world.judge([...left.flatMap(({ files }) => files), ...plan.leftOut]);
    if (judged === 0) {
      world.say('the coupler judges no function this change touches');
      return { stop: false, judged };
    }
    if (certain.length > 0) {
      world.say(`\n✗ the coupler refuses what no test still to run could clear, as ship's coupling step would${left.length > 0 ? `, so ${left.map(({ layer }) => layer).join(', ')} did not run` : ''}:`);
      certain.flatMap(refusedSaid).forEach(world.say);
      world.say(`what proves one: npm run coupling:fn -- ${certain[0]!.file}#${certain[0]!.name} --no-run`);
      return { stop: true, judged };
    }
    const passing = judged - blocking.length;
    const waiting = blocking.length > 0 ? `, ${blocking.length} ${blocking.length === 1 ? 'waits' : 'wait'} on a test still to run` : '';
    if (left.length > 0 || blocking.length === 0) world.say(`the coupler: ${passing} of ${changedFunctions(judged)} ${passing === 1 ? 'passes' : 'pass'}${waiting}`);
    else for (const line of ['not settled here, since a test file left to ship could still clear it:', ...blocking.flatMap(refusedSaid)]) world.say(line);
    return { stop: false, judged };
  };
  const first = refused(0);
  if (first.stop) return 1;
  for (const [at, { layer, files: own, of }] of plan.layers.entries()) {
    world.say(`\n━━ ${layer}: ${own.length} of ${of} files`);
    if (!await world.files(layer, own)) {
      const left = plan.layers.slice(at + 1).map((one) => one.layer);
      world.say(`\n✗ the ${layer} layer failed${left.length > 0 ? `, so ${left.join(', ')} did not run` : ''}`);
      const failed = world.failed();
      if (failed.length === 0) world.say(`the ${layer} layer failed naming no test file: what it said is above`);
      else for (const line of ['run what failed alone:', ...aloneCommands(failed).map((command) => `  ${command}`)]) world.say(line);
      return 1;
    }
    if (first.judged > 0 && refused(at + 1).stop) return 1;
  }
  if (plan.layers.length > 0) world.say(`\n✓ ${plan.layers.map(({ layer }) => layer).join(', ')} passed`);
  return 0;
}
