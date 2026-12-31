import type { SuiteReached } from '../lib/gate-since.js';
import { scriptReaders, SHELL_SCRIPT } from '../lib/gates.js';
import { aloneCommands, layerOf, ownTestsOf } from '../lib/owed.js';
import { LAYER_BUDGET, type Tier } from '../lib/timings.js';
import type { Graph } from './graph.js';
import { everyPathOf, gatherChange, rerunWithReaders, type Change, type ShellReaders } from './impact.js';

export const USAGE = 'npm run test:reached -- [--since <ref>]';

const LAYERS = Object.keys(LAYER_BUDGET) as Tier[];
const BATS = /\.bats$/;
const NAMED = 8;

export interface ReachedAsked {
  graph: Graph;
  change: Change;
  planned: readonly string[];
  tierFiles: readonly string[];
  shell: ShellReaders;
  suites: readonly SuiteReached[];
  wholeCheckout: readonly string[];
}

export interface LayerReached { layer: Tier; files: string[]; of: number }

export interface ReachedPlan {
  placed: { file: string; said: string }[];
  forcing: string[];
  layers: LayerReached[];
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

const files = (count: number): string => (count === 1 ? '1 test file' : `${count} test files`);

const named = (all: readonly string[]): string => `${all.slice(0, NAMED).join(', ')}${all.length > NAMED ? ` and ${all.length - NAMED} more` : ''}`;

function runsByItself(file: string, { shell, tierFiles }: ReachedAsked): string[] {
  const inBats = SHELL_SCRIPT.test(file) && scriptReaders(file, shell.referencing, shell.read).readers.some((reader) => BATS.test(reader));
  const own = inBats || BATS.test(file) ? ownTestsOf(['.bats'], () => true) : [file];
  return own.filter((one) => tierFiles.includes(one));
}

export function planReached(asked: ReachedAsked): ReachedPlan {
  const { graph, change, planned, tierFiles, shell } = asked;
  const placed: ReachedPlan['placed'] = [];
  const forcing: string[] = [];
  const reached = new Set<string>();
  const gone = new Set(change.gone);
  for (const file of everyPathOf(change)) {
    const read = gatherChange(onlyOf(change, file));
    if (everyPathOf(read).length === 0) {
      placed.push({ file, said: 'read by no tier test file' });
      continue;
    }
    const plan = rerunWithReaders(graph, read, planned, shell);
    if (plan.full) {
      forcing.push(plan.because);
      placed.push({ file, said: `forces every test file: ${plan.because}` });
      continue;
    }
    const own = [...new Set([...plan.tests, ...runsByItself(file, asked)])].sort();
    const by = own.length === 0 ? undefined : `reached by ${files(own.length)}: ${named(own)}`;
    placed.push({ file, said: gone.has(file) ? `gone, and ${by ? `what still names it is ${by}` : 'no test file reaches what still names it'}` : by ?? 'no test file reaches it' });
    for (const test of own) reached.add(test);
  }
  const all = [...new Set([...tierFiles, ...planned])].sort();
  const running = new Set(forcing.length > 0 ? all : reached);
  const layers = LAYERS.flatMap((layer): LayerReached[] => {
    const inLayer = all.filter((file) => layerOf(file) === layer);
    const mine = inLayer.filter((file) => running.has(file));
    return mine.length === 0 ? [] : [{ layer, files: mine, of: inLayer.length }];
  });
  return { placed, forcing, layers, suites: asked.suites, leftToShip: asked.wholeCheckout.filter((test) => !running.has(test)) };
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
  const full = plan.forcing.length > 0;
  return [
    `${plan.placed.length === 1 ? '1 file' : `${plan.placed.length} files`} changed since ${since}`,
    ...plan.placed.map(({ file, said }) => `  ${file}: ${said}`),
    ...(full ? [`every layer runs in full, since the plan cannot narrow ${plan.forcing.join('; ')}`] : []),
    ...(plan.layers.length === 0 ? ['no tier test file runs'] : ['what runs, each layer once the one before it passed:']),
    ...plan.layers.map(({ layer, files: own, of }) => `  ${layer}: ${full ? `all ${of}` : `${own.length} of ${of}`} files`),
    ...(plan.leftToShip.length === 0 ? [] : [plan.leftToShip.length === 1 ? '1 test file reads the whole checkout and is left to ship' : `${plan.leftToShip.length} test files read the whole checkout and are left to ship`]),
    ...suitesSaid(plan.suites),
  ];
}

export interface ReachedWorld {
  files: (layer: Tier, files: readonly string[]) => Promise<boolean>;
  whole: (layer: Tier) => boolean;
  failed: () => string[];
  say: (line: string) => void;
}

export async function runReached(plan: ReachedPlan, world: ReachedWorld): Promise<number> {
  const full = plan.forcing.length > 0;
  for (const [at, { layer, files: own, of }] of plan.layers.entries()) {
    world.say(`\n━━ ${layer}: ${full ? `all ${of}` : `${own.length} of ${of}`} files`);
    if (full ? world.whole(layer) : await world.files(layer, own)) continue;
    const left = plan.layers.slice(at + 1).map((one) => one.layer);
    world.say(`\n✗ the ${layer} layer failed${left.length > 0 ? `, so ${left.join(', ')} did not run` : ''}`);
    const failed = world.failed();
    if (failed.length === 0) world.say(`the ${layer} layer failed naming no test file: what it said is above`);
    else for (const line of ['run what failed alone:', ...aloneCommands(failed).map((command) => `  ${command}`)]) world.say(line);
    return 1;
  }
  if (plan.layers.length > 0) world.say(`\n✓ ${plan.layers.map(({ layer }) => layer).join(', ')} passed`);
  return 0;
}
