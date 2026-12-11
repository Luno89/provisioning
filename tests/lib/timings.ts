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

export const LAYER_BUDGET: Record<Layer, number> = { unit: 120, component: 300, contract: 300, dependency: 900, container: 900 };

const HELD: ReadonlySet<Tier> = new Set<Tier>(['component', 'contract', 'dependency', 'container']);

const TIER_NAME: Record<Tier, string> = {
  unit: 'a unit test', component: 'a component test', contract: 'a contract test', dependency: 'a dependency test', container: 'a container test', integration: 'an integration test',
};

const brief = (seconds: number): string => (seconds < 10 ? `${Number(seconds.toFixed(1))} s` : `${Math.round(seconds)} s`);

export interface TestTime { name: string; tier: Tier; seconds: number }

export const slowTests = (tests: readonly TestTime[]): TestTime[] =>
  tests.filter((test) => test.seconds > TEST_BUDGET[test.tier]).sort((a, b) => b.seconds - a.seconds);

export const overBudgetLine = (test: TestTime): string =>
  `${test.name}: ${brief(test.seconds)}, over the ${TEST_BUDGET[test.tier]} s ${TIER_NAME[test.tier]} may take`;

export function overBudget(tests: readonly TestTime[]): string[] {
  return slowTests(tests).map(overBudgetLine);
}

export function heldOverBudget(tests: readonly TestTime[]): string[] {
  return overBudget(tests.filter((test) => HELD.has(test.tier)));
}

export const isHeld = (tier: Tier): boolean => HELD.has(tier);

export function tierOf(project: string): Tier {
  if (project in TEST_BUDGET) return project as Tier;
  throw new Error(`the test project ${project} is no layer, so it has no budget: name it one of ${Object.keys(TEST_BUDGET).join(', ')}`);
}

const minutes = (seconds: number): string => `${(seconds / 60).toFixed(1)} min`;

export function layerOverBudget(layer: Layer, seconds: number): string | undefined {
  return seconds > LAYER_BUDGET[layer] ? `the ${layer} layer took ${minutes(seconds)}, over the ${minutes(LAYER_BUDGET[layer])} it may take` : undefined;
}
