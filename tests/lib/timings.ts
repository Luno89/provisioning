import { appendFileSync, closeSync, existsSync, openSync, readSync, renameSync, writeFileSync } from 'node:fs';

export type TimedKind = 'step' | 'check' | 'file' | 'test' | 'hook' | 'setup' | 'teardown' | 'sweep' | 'layer';

export interface Timed {
  at: string;
  commit: string;
  kind: TimedKind;
  name: string;
  seconds: number;
}

export const TIMINGS_FILE = 'timings.jsonl';

export const SLOWER = { factor: 1.5, atLeastSeconds: 60, atLeastSecondsForATest: 5, runs: 5 } as const;

export function keepTimings(file: string, rows: readonly Timed[]): void {
  if (rows.length > 0) appendFileSync(file, rows.map((row) => `${JSON.stringify(row)}\n`).join(''));
}

export function eachTimingIn(file: string, visit: (row: Timed) => void, chunkBytes = 1 << 20): void {
  if (!existsSync(file)) return;
  const fd = openSync(file, 'r');
  try {
    const chunk = Buffer.alloc(chunkBytes);
    let rest = '';
    for (let read = readSync(fd, chunk); read > 0; read = readSync(fd, chunk)) {
      const lines = (rest + chunk.toString('utf8', 0, read)).split('\n');
      rest = lines.pop() ?? '';
      for (const line of lines) if (line) visit(JSON.parse(line) as Timed);
    }
    if (rest) visit(JSON.parse(rest) as Timed);
  } finally {
    closeSync(fd);
  }
}

export function timingsIn(file: string, chunkBytes?: number): Timed[] {
  const rows: Timed[] = [];
  eachTimingIn(file, (row) => { rows.push(row); }, chunkBytes);
  return rows;
}

export const MAX_ACTIVE_COMMITS = 20;

export function compactTimings(rows: readonly Timed[], activeCommits = MAX_ACTIVE_COMMITS): Timed[] {
  const commitLatest = new Map<string, { at: string; order: number }>();
  rows.forEach((row, order) => {
    const prev = commitLatest.get(row.commit);
    if (!prev || row.at >= prev.at) commitLatest.set(row.commit, { at: row.at, order });
  });
  const active = new Set(
    [...commitLatest.entries()]
      .sort(([, a], [, b]) => a.at.localeCompare(b.at) || a.order - b.order)
      .slice(-activeCommits)
      .map(([commit]) => commit),
  );
  const latestPerKeyCommit = new Map<string, Map<string, Timed>>();
  for (const row of rows) {
    const key = `${row.kind} ${row.name}`;
    let perCommit = latestPerKeyCommit.get(key);
    if (!perCommit) {
      perCommit = new Map<string, Timed>();
      latestPerKeyCommit.set(key, perCommit);
    }
    perCommit.delete(row.commit);
    perCommit.set(row.commit, row);
  }
  const kept: Timed[] = [];
  for (const perCommit of latestPerKeyCommit.values()) {
    const entries = [...perCommit.values()];
    const newest = entries.at(-1);
    if (!newest || !active.has(newest.commit)) continue;
    kept.push(...entries.slice(-(SLOWER.runs + 1)));
  }
  return kept;
}

export function trimTimings(file: string): Timed[] {
  const kept = compactTimings(timingsIn(file));
  writeFileSync(`${file}.next`, kept.map((row) => `${JSON.stringify(row)}\n`).join(''));
  renameSync(`${file}.next`, file);
  return kept;
}

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

export const farPast = (kind: TimedKind, seconds: number, usual: number): boolean =>
  seconds >= usual * SLOWER.factor && seconds - usual >= (kind === 'test' ? SLOWER.atLeastSecondsForATest : SLOWER.atLeastSeconds);

export const usuallySaid = (seconds: number, usual: { seconds: number; runs: number }): string =>
  `${shown(seconds)}, usually ${shown(usual.seconds)} over its last ${usual.runs} run${usual.runs === 1 ? '' : 's'}`;

const shown = (seconds: number): string => (seconds >= 120 ? `${(seconds / 60).toFixed(1)} min` : `${Math.round(seconds)} s`);

export const slowerFirst = (slow: readonly string[], under = ''): string[] =>
  (slow.length === 0 ? [] : [`${under}‼ much slower than usual:`, ...slow.map((one) => `${under}${under}  ${one}`)]);

const recentRuns =(rows: readonly Timed[]): Timed[] => [...new Map(rows.map((row) => [row.commit, row])).values()].slice(-SLOWER.runs);

export function usualOf(history: readonly Timed[], kind: TimedKind, name: string): { seconds: number; runs: number } | undefined {
  const recent = recentRuns(history.filter((row) => row.kind === kind && row.name === name));
  return recent.length === 0 ? undefined : { seconds: median(recent.map((row) => row.seconds)), runs: recent.length };
}

const MAY_BE_LONG = Number.MAX_VALUE;

export const longestFirst = (a: number | undefined, b: number | undefined): number => (b ?? MAY_BE_LONG) - (a ?? MAY_BE_LONG);

export function slowerThanUsual(history: readonly Timed[], commit: string): string[] {
  const latest = new Map<string, Timed>();
  const before = new Map<string, Timed[]>();
  for (const row of history) {
    const key = `${row.kind} ${row.name}`;
    if (row.commit === commit) latest.set(key, row);
    else before.set(key, [...(before.get(key) ?? []), row]);
  }
  const slower: string[] = [];
  for (const [key, now] of latest) {
    const earlier = recentRuns(before.get(key) ?? []);
    if (earlier.length === 0) continue;
    const usual = median(earlier.map((row) => row.seconds));
    if (farPast(now.kind, now.seconds, usual)) slower.push(`${now.kind} ${now.name}: ${usuallySaid(now.seconds, { seconds: usual, runs: earlier.length })}`);
  }
  return slower.sort();
}

export type Layer = 'unit' | 'component' | 'contract' | 'dependency' | 'container';

export type Tier = Layer | 'integration';

export const TEST_BUDGET: Record<Tier, number> = { unit: 1, component: 10, contract: 10, dependency: 60, container: 60, integration: 30 };

export const SETUP_BUDGET: Partial<Record<Tier, number>> = { dependency: 120, container: 120 };

export const FLAT_AT_LEAST: Record<Tier, number> = { unit: 10, component: 60, contract: 60, dependency: 300, container: 300, integration: 300 };

export const SETUP_FLAT_AT_LEAST = 600;

export const SWEEP_FLAT_AT_LEAST = 600;

export const TEST_LIMIT_ASKED = 'KOALA_TEST_HANG_LIMIT';

export const SETUP_LIMIT_ASKED = 'KOALA_SETUP_HANG_LIMIT';

export const SWEEP_LIMIT_ASKED = 'KOALA_SWEEP_HANG_LIMIT';

export const LAYER_LIMIT_ASKED = 'KOALA_LAYER_HANG_LIMIT';

const inStep = (step: string | undefined): string => (step === undefined ? 'outside any named step' : `in its step ${step}`);

export const sweepWhat = (step: string | undefined): string => `the sweep of what gone test runs left, ${inStep(step)}`;

export const setupWhat = (layer: string, step: string | undefined): string => `the ${layer} layer's global setup, ${inStep(step)}`;

export const teardownWhat = (layer: string, step: string | undefined): string => `the ${layer} layer's global setup teardown, ${inStep(step)}`;

export const layerWhat = (layer: string, workspace: string): string => `the ${layer} layer of ${workspace}`;

export const OVER_BUDGET = 'KOALA_OVER_BUDGET';

export const REPORTED = 'over budget (reported until a baseline)';

const setupBudgetOf = (tier: Tier): number => SETUP_BUDGET[tier] ?? TEST_BUDGET[tier];

const LAYER_IN_NAME = new RegExp(`\\.(${Object.keys(TEST_BUDGET).filter((tier) => tier !== 'unit').join('|')})\\.test\\.`);

export const withoutLayer = (file: string): string => file.replace(LAYER_IN_NAME, '.test.');

export const LAYER_BUDGET: Record<Tier, number> = { unit: 120, component: 300, contract: 300, dependency: 900, container: 900, integration: 900 };

export const layerFlatAtLeast = (layer: Tier): number => LAYER_BUDGET[layer] * 2;

const TIER_NAME: Record<Tier, string> = {
  unit: 'a unit test', component: 'a component test', contract: 'a contract test', dependency: 'a dependency test', container: 'a container test', integration: 'an integration test',
};

const brief = (seconds: number): string => (seconds < 10 ? `${Number(seconds.toFixed(1))} s` : `${Math.round(seconds)} s`);

export interface TestTime { name: string; tier: Tier; seconds: number }

const slowest = (a: TestTime, b: TestTime): number => b.seconds - a.seconds;

export function overBudget(tests: readonly TestTime[]): string[] {
  return tests.filter((test) => test.seconds > TEST_BUDGET[test.tier]).sort(slowest)
    .map((test) => `${test.name}: ${brief(test.seconds)}, past the ${TEST_BUDGET[test.tier]} s budget of ${TIER_NAME[test.tier]}, ${REPORTED}`);
}

export function setupOverBudget(setups: readonly TestTime[]): string[] {
  return setups.filter((setup) => setup.seconds > setupBudgetOf(setup.tier)).sort(slowest)
    .map((setup) => `${setup.name}: its shared setup took ${brief(setup.seconds)}, past the ${setupBudgetOf(setup.tier)} s budget of the setup of ${TIER_NAME[setup.tier]}, ${REPORTED}`);
}

export function tierOf(project: string): Tier {
  if (project in TEST_BUDGET) return project as Tier;
  throw new Error(`the test project ${project} is no layer, so it has no budget: name it one of ${Object.keys(TEST_BUDGET).join(', ')}`);
}

export function layerOverBudget(layer: Tier, seconds: number, budget: number = LAYER_BUDGET[layer]): string | undefined {
  return seconds > budget ? `the ${layer} layer took ${shown(seconds)}, past its ${shown(budget)} budget, ${REPORTED}` : undefined;
}

const notStarted = (ran: readonly string[]): string =>
  ran.length === 0 ? 'before any of its files had started' : `after ${ran.join(', ')} had run, before any file of the next had started`;

export const layerRunning = (running: readonly string[], ran: readonly string[] = []): string =>
  (running.length > 0 ? `while running:\n${running.map((one) => `  ${one}`).join('\n')}` : notStarted(ran));
