import type { SuiteReached } from '../lib/gate-since.js';
import { scriptReaders, SHELL_SCRIPT } from '../lib/gates.js';
import { aloneCommands, layerOf, ownTestsOf } from '../lib/owed.js';
import { LAYER_BUDGET, type Tier } from '../lib/timings.js';
import type { Graph } from './graph.js';
import { gatherChange, pathsOf, rerunWithReaders, seenByEveryTest, type Change, type ShellReaders } from './impact.js';

export const USAGE = 'npm run test:reached -- [--since <ref>]';

const LAYERS = Object.keys(LAYER_BUDGET) as Tier[];
const BATS = /\.bats$/;
const NAMED = 8;

export interface ReachedAsked {
  graph: Graph;
  change: Change;
  gone: readonly string[];
  planned: readonly string[];
  tierFiles: readonly string[];
  shell: ShellReaders;
  suites: readonly SuiteReached[];
}

export interface LayerReached { layer: Tier; files: string[]; of: number }

export interface ReachedPlan {
  placed: { file: string; said: string }[];
  forcing: string[];
  layers: LayerReached[];
  unheld: string[];
  suites: readonly SuiteReached[];
}

export function sinceAsked(args: readonly string[]): { ref: string } | { refused: string } {
  if (args.length === 0) return { ref: 'main' };
  const [flag, ref, ...more] = args;
  return flag === '--since' && ref && more.length === 0 ? { ref } : { refused: USAGE };
}

function onlyOf(change: Change, file: string): Change {
  const at = <T>(all: Readonly<Record<string, T>>): Record<string, T> => (all[file] === undefined ? {} : { [file]: all[file] });
  return { whole: change.whole.filter((path) => path === file), lines: at(change.lines), removedAfter: at(change.removedAfter) };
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
  const unheld = new Set<string>();
  for (const file of pathsOf(change)) {
    const read = gatherChange(onlyOf(change, file));
    if (pathsOf(read).length === 0) {
      placed.push({ file, said: 'read by no tier test file' });
      continue;
    }
    const plan = rerunWithReaders(graph, read, planned, shell);
    if (plan.full) {
      const because = seenByEveryTest(file) ? `${file}, which every test file runs under` : plan.because;
      forcing.push(because);
      placed.push({ file, said: `forces every test file: ${because}` });
      continue;
    }
    const own = [...new Set([...plan.tests, ...runsByItself(file, asked)])].sort();
    placed.push({ file, said: own.length === 0 ? 'no test file reaches it' : `reached by ${files(own.length)}: ${named(own)}` });
    for (const test of own) reached.add(test);
    for (const test of plan.unheld) unheld.add(test);
  }
  for (const file of asked.gone) placed.push({ file, said: 'gone, and the plan places no deleted file: what still names it is found by the typecheck' });
  const all = [...new Set([...tierFiles, ...planned])].sort();
  const running = new Set(forcing.length > 0 ? all : [...reached, ...unheld]);
  const layers = LAYERS.flatMap((layer): LayerReached[] => {
    const inLayer = all.filter((file) => layerOf(file) === layer);
    const mine = inLayer.filter((file) => running.has(file));
    return mine.length === 0 ? [] : [{ layer, files: mine, of: inLayer.length }];
  });
  return { placed, forcing, layers, unheld: [...unheld].filter((file) => !reached.has(file)).sort(), suites: asked.suites };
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
    ...(full || plan.unheld.length === 0 ? [] : [`  of these, ${files(plan.unheld.length)} the code graph does not hold, which the plan runs since references cannot place ${plan.unheld.length === 1 ? 'it' : 'them'}`]),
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
