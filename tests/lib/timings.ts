import { appendFileSync, closeSync, existsSync, openSync, readSync, renameSync, writeFileSync } from 'node:fs';

export type TimedKind = 'step' | 'check' | 'file' | 'test';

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

export function timingsIn(file: string, chunkBytes = 1 << 20): Timed[] {
  if (!existsSync(file)) return [];
  const rows: Timed[] = [];
  const fd = openSync(file, 'r');
  try {
    const chunk = Buffer.alloc(chunkBytes);
    let rest = '';
    for (let read = readSync(fd, chunk); read > 0; read = readSync(fd, chunk)) {
      const lines = (rest + chunk.toString('utf8', 0, read)).split('\n');
      rest = lines.pop() ?? '';
      for (const line of lines) if (line) rows.push(JSON.parse(line) as Timed);
    }
    if (rest) rows.push(JSON.parse(rest) as Timed);
  } finally {
    closeSync(fd);
  }
  return rows;
}

export function compactTimings(rows: readonly Timed[]): Timed[] {
  const commitsOf = new Map<string, string[]>();
  for (const row of rows) {
    const key = `${row.kind} ${row.name}`;
    const seen = commitsOf.get(key) ?? [];
    if (!seen.includes(row.commit)) seen.push(row.commit);
    commitsOf.set(key, seen);
  }
  const keptOf = new Map([...commitsOf].map(([key, commits]) => [key, new Set(commits.slice(-(SLOWER.runs + 1)))]));
  return rows.filter((row) => keptOf.get(`${row.kind} ${row.name}`)!.has(row.commit));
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

const shown = (seconds: number): string => (seconds >= 120 ? `${(seconds / 60).toFixed(1)} min` : `${Math.round(seconds)} s`);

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
    const earlier = [...new Map((before.get(key) ?? []).map((row) => [row.commit, row])).values()].slice(-SLOWER.runs);
    if (earlier.length === 0) continue;
    const usual = median(earlier.map((row) => row.seconds));
    if (now.seconds >= usual * SLOWER.factor && now.seconds - usual >= (now.kind === 'test' ? SLOWER.atLeastSecondsForATest : SLOWER.atLeastSeconds)) {
      slower.push(`${now.kind} ${now.name}: ${shown(now.seconds)}, usually ${shown(usual)} over its last ${earlier.length} run${earlier.length === 1 ? '' : 's'}`);
    }
  }
  return slower.sort();
}

export type Layer = 'unit' | 'component' | 'contract' | 'dependency' | 'container';

export type Tier = Layer | 'integration';

export const TEST_BUDGET: Record<Tier, number> = { unit: 1, component: 10, contract: 10, dependency: 60, container: 60, integration: 30 };

export const SETUP_BUDGET: Partial<Record<Tier, number>> = { dependency: 120, container: 120 };

export const COLLECTOR_BUDGET = 10;

export const UNIT_HANG_BUDGET = 10;

export type TimedRun = 'plain' | 'coverage';

export const timedRunOf = (env: NodeJS.ProcessEnv): TimedRun => (env.COUPLING_COVERAGE ? 'coverage' : 'plain');

const hangOnly = (tier: Tier, run: TimedRun): boolean => tier === 'unit' && run === 'coverage';

export const collectorLimit = COLLECTOR_BUDGET * 1000;

const setupBudgetOf = (tier: Tier): number => SETUP_BUDGET[tier] ?? TEST_BUDGET[tier];

const LAYER_IN_NAME = new RegExp(`\\.(${Object.keys(TEST_BUDGET).filter((tier) => tier !== 'unit').join('|')})\\.test\\.`);

export const withoutLayer = (file: string): string => file.replace(LAYER_IN_NAME, '.test.');

export const LAYER_BUDGET: Record<Tier, number> = { unit: 120, component: 300, contract: 300, dependency: 900, container: 900, integration: 900 };

const TIER_NAME: Record<Tier, string> = {
  unit: 'a unit test', component: 'a component test', contract: 'a contract test', dependency: 'a dependency test', container: 'a container test', integration: 'an integration test',
};

const brief = (seconds: number): string => (seconds < 10 ? `${Number(seconds.toFixed(1))} s` : `${Math.round(seconds)} s`);

export interface TestTime { name: string; tier: Tier; seconds: number }

export const slowTests = (tests: readonly TestTime[], run: TimedRun = 'plain'): TestTime[] =>
  tests.filter((test) => !hangOnly(test.tier, run) && test.seconds > TEST_BUDGET[test.tier]).sort((a, b) => b.seconds - a.seconds);

export const overBudgetLine = (test: TestTime): string =>
  `${test.name}: ${brief(test.seconds)}, over the ${TEST_BUDGET[test.tier]} s ${TIER_NAME[test.tier]} may take`;

export function overBudget(tests: readonly TestTime[], run: TimedRun = 'plain'): string[] {
  return slowTests(tests, run).map(overBudgetLine);
}

export const timeLimitOf = (tier: Tier, run: TimedRun = 'plain'): number => (hangOnly(tier, run) ? UNIT_HANG_BUDGET : TEST_BUDGET[tier]) * 1000;

export const setupLimitOf = (tier: Tier, run: TimedRun = 'plain'): number => (hangOnly(tier, run) ? UNIT_HANG_BUDGET : setupBudgetOf(tier)) * 1000;

export const collectorStopped = (message: string, tier: Tier, run: TimedRun = 'plain'): boolean => {
  const limit = /^Hook timed out in (\d+)ms/.exec(message)?.[1];
  return limit !== undefined && Number(limit) === collectorLimit && collectorLimit !== setupLimitOf(tier, run);
};

const UNJUDGED = "under coverage, which judges no unit test's time";

export const stoppedLine = (name: string, tier: Tier, hook?: string, byCollector = false, run: TimedRun = 'plain'): string =>
  hook && byCollector
    ? `${name} > ${hook}: stopped at ${COLLECTOR_BUDGET} s, the most the coupling collector's hook may take`
    : hangOnly(tier, run)
    ? `${name}${hook ? ` > ${hook}` : ''}: stopped at ${UNIT_HANG_BUDGET} s, the hang limit of ${hook ? 'a hook of ' : ''}${TIER_NAME[tier]} ${UNJUDGED}`
    : hook
    ? `${name} > ${hook}: stopped at ${setupBudgetOf(tier)} s, the most a hook of ${TIER_NAME[tier]} may take`
    : `${name}: stopped at ${TEST_BUDGET[tier]} s, the most ${TIER_NAME[tier]} may take`;

export function tierOf(project: string): Tier {
  if (project in TEST_BUDGET) return project as Tier;
  throw new Error(`the test project ${project} is no layer, so it has no budget: name it one of ${Object.keys(TEST_BUDGET).join(', ')}`);
}

const minutes = (seconds: number): string => `${(seconds / 60).toFixed(1)} min`;

export function layerOverBudget(layer: Tier, seconds: number): string | undefined {
  return seconds > LAYER_BUDGET[layer] ? `the ${layer} layer took ${minutes(seconds)}, over the ${minutes(LAYER_BUDGET[layer])} it may take` : undefined;
}

export const layerStoppedLine = (layer: Tier, budget: number, running: readonly string[]): string =>
  `the ${layer} layer was stopped at ${shown(budget)}, the most it may take${running.length > 0 ? `, while running:\n${running.map((one) => `  ${one}`).join('\n')}` : ', before any of its files had started'}`;
