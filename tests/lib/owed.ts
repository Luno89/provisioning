import { projectOfTest } from '../tiers/projects.js';
import type { Failures } from './audits.js';
import { INTEGRATION_STEPS, SOAK_STEPS, type GateRecord } from './gates.js';
import { runsFrom, siblingTests } from './tdd-gate.js';
import { LAYER_BUDGET, type Tier } from './timings.js';

export interface Place { branch: string; holds: (commit: string) => boolean; exists: (file: string) => boolean }

export interface Owed { file: string; at: string; why: string }

export const NO_BRANCH = 'HEAD';

const CHEAPEST_FIRST = Object.keys(LAYER_BUDGET) as Tier[];
const TIER_FILE = /^(?:(?:apps|packages)\/[^/]+\/|tests\/(?:lib|lint|coupling|copies|alignment|tiers|root-steps)\/(?=[^/]+$)).*\.test\.(?:ts|tsx|mjs)$/;
const IN_A_FIXTURE = /(^|\/)fixture[^/]*\//;

export const isTierFile = (file: string): boolean => TIER_FILE.test(file) && !IN_A_FIXTURE.test(file);

export const layerOf = (file: string): Tier => projectOfTest(file) as Tier;

export const layerPlace = (layer: Tier): number => CHEAPEST_FIRST.indexOf(layer);

const byLayer = (a: string, b: string): number => layerPlace(layerOf(a)) - layerPlace(layerOf(b)) || a.localeCompare(b);

export function openFailures(failures: Failures, place: Place): Owed[] {
  const standsHere = (branch: string, commit: string | undefined): boolean =>
    branch === NO_BRANCH || place.branch === NO_BRANCH ? commit !== undefined && place.holds(commit) : branch === place.branch;
  return Object.entries(failures).flatMap(([file, all]): Owed[] => {
    const last = all.at(-1);
    if (last?.branch === undefined || last.passed !== undefined || !isTierFile(file)) return [];
    return standsHere(last.branch, last.commit) && place.exists(file) ? [{ file, at: last.at, why: last.why ?? '' }] : [];
  }).sort((a, b) => byLayer(a.file, b.file));
}

export const owedFailures = (open: readonly Owed[], passed: ReadonlyMap<string, string>): Owed[] =>
  open.filter(({ file, at }) => (passed.get(file) ?? '') <= at);

export function settled(failures: Failures, passed: readonly string[], branch: string, at: string): Failures {
  const now = passed.flatMap((file): Array<[string, Failures[string]]> => {
    const all = failures[file];
    const last = all?.at(-1);
    return !all || !last || last.branch !== branch || last.passed !== undefined ? [] : [[file, [...all.slice(0, -1), { ...last, passed: at }]]];
  });
  return now.length === 0 ? failures : { ...failures, ...Object.fromEntries(now) };
}

export function aloneCommands(files: readonly string[], root = ''): string[] {
  const groups = new Map<string, { workspace: string; layer: Tier; files: string[] }>();
  for (const test of [...new Set(files)].sort(byLayer)) {
    const layer = layerOf(test);
    const { workspace, file } = runsFrom(test);
    const key = `${layer} ${workspace}`;
    const group = groups.get(key) ?? { workspace, layer, files: [] };
    group.files.push(file);
    groups.set(key, group);
  }
  return [...groups.values()].map(({ workspace, layer, files: own }) => `cd ${root}${workspace} && npx vitest run --project ${layer} ${own.join(' ')}`);
}

export function ownTestsOf(changed: readonly string[], exists: (file: string) => boolean): string[] {
  const own = changed.flatMap((path) => {
    if (path.endsWith('.bats')) return [`tests/lib/scripts-bats.test.ts`];
    return isTierFile(path) ? [path] : siblingTests(path, exists);
  });
  return [...new Set(own)].filter((file) => isTierFile(file) && exists(file)).sort(byLayer);
}

export const unrun = (tests: readonly string[], passed: ReadonlyMap<string, string>): string[] => tests.filter((file) => !passed.has(file));

const LONG_STEPS = new Set([...INTEGRATION_STEPS, ...SOAK_STEPS].map((step) => step.script));

export function ranLong(record: GateRecord | undefined): boolean {
  const passed = (record?.checked ?? []).some((step) => LONG_STEPS.has(step.script) && step.scope?.ran !== 'nothing');
  return passed || (record?.failed ?? []).some((step) => LONG_STEPS.has(step.script) && !step.why.some((why) => why.startsWith('not run: ')));
}

const testFiles = (count: number, one: string, many: string): string => (count === 1 ? `1 test file ${one}` : `${count} test files ${many}`);

export const failedSaidOwed = (owed: readonly Owed[], branch: string): string =>
  `${testFiles(owed.length, 'failed', 'failed')} on the last run of ${branch} and ${owed.length === 1 ? 'has' : 'have'} not passed on this code since: ${owed.map(({ file, at }) => `${file} (${at})`).join(', ')}`;

export const changedSaid = (tests: readonly string[], since: string): string =>
  `${testFiles(tests.length, 'of what changed', 'of what changed')} since the last long run (${since.slice(0, 12)}) ${tests.length === 1 ? 'has' : 'have'} not run on this code: ${tests.join(', ')}`;
