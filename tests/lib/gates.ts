import { createHash } from 'node:crypto';
import { COOLING_OFF_DAYS, devOnly, type JudgedVulnerability, type Vulnerability } from '../../apps/backend/src/platform/lib/dependency-rule.js';
import { measuring } from '../coupling/live.js';
import { codeRuns, shellRuns } from './script-runs.js';
import { shortName } from './step-names.js';
import { WORLD_A_VARIABLE } from './suite-contract.js';
import { KOALA_MACHINE_MB, LAB_ROOT_MB, MESH_MACHINE_MB, OTHER_MACHINE_MB } from './vm-memory.js';

export { RUN_LOG_FILES, shortName } from './step-names.js';
export { COOLING_OFF_DAYS, compareVersions, devOnly, fixOf, judgeVulnerabilities, type JudgedVulnerability, type Vulnerability } from '../../apps/backend/src/platform/lib/dependency-rule.js';

export const LEDGER_FILES = ['tests/last-passed.json', 'tests/LAST-PASSED.md', 'tests/coupling/untested.json', 'tests/copies/baseline.json', 'tests/test-failures.json', 'tests/vulnerabilities.json'];

export const UNTESTED_FILE = 'tests/coupling/untested.json';
export const SHIP_LEDGER_FILES = LEDGER_FILES.filter((path) => path !== UNTESTED_FILE);

export function ledgerMessage(commit: string, lane: 'ship' | 'soak', failed: readonly string[] | undefined, passed?: readonly string[]): string {
  const records = `The live ledger records ${commit.slice(0, 12)}`;
  const names = (scripts: readonly string[]): string => scripts.map((script) => script.replace(/^test:/, '')).join(', ');
  if (failed === undefined) return lane === 'soak' ? `${records} not yet soaked, with no suite failing` : `${records} failing before its steps ran`;
  if (failed.length > 0) return `${records} failing ${names(failed)}${lane === 'soak' ? ' in the soak' : ''}`;
  return `${records} passing ${passed ? names(passed) : lane}`;
}

export interface GateStep { name: string; script: string; ownKoala?: true; runnersCanary?: true; neverCarried?: string; memoryMB?: number; alone?: true; world?: string; destroysWorld?: true; provides?: readonly string[]; needs?: readonly string[]; stopsRun?: string }

export const WORLD_A = 'A';
const WORLD_A_MB = LAB_ROOT_MB + KOALA_MACHINE_MB;

export const UNIT_STEPS: GateStep[] = [
  { name: 'the pinned binaries, fetched and checked', script: 'setup:binaries', stopsRun: 'every later step runs the pinned binaries it fetches' },
  { name: 'typecheck and the unit tier', script: 'test:unit' },
  { name: 'lint', script: 'lint' },
];

export const INTEGRATION_STEPS: GateStep[] = [
  { name: 'every layer, gathering what each runs', script: 'test:integration:coupled' },
];

export const E2E_STEPS: GateStep[] = [
  { name: 'a person in a browser: sign-in, a first model and a chat, Home, Settings, sign-out', script: 'test:browser-live', ownKoala: true, runnersCanary: true },
  { name: 'the mechanics checks', script: 'test:checks-live' },
  { name: 'v1 in a browser: signed in through root, this machine and its GPUs, vLLM and then TabbyAPI on NVIDIA or Radiance on AMD deployed through the wizard and chatted with', script: 'test:v1-live' },
  { name: 'an Odoo release cut over and rolled back, its story played by a scripted model', script: 'test:odoo-release-live' },
  { name: 'a person invited to a project makes their account at root, is signed in to the owner\'s Koala for that project alone, and is cut off when removed', script: 'test:collaborators-live' },
  { name: 'an app shared on its own: the person makes their account at root, lands in the app with its normal role, and is refused once it is taken away', script: 'test:sharing-live' },
];

export const LAYER_STEPS: GateStep[] = [
  { name: 'the coupling rules, over the unit and integration tiers', script: 'test:coupling' },
];

export const SHIP_STEPS: GateStep[] = [...UNIT_STEPS, ...INTEGRATION_STEPS, ...LAYER_STEPS];

const GATHERING: readonly string[] = INTEGRATION_STEPS.map((step) => step.script);

export const RELEASE_STEPS: GateStep[] = [
  { name: 'a machine joins over the mesh with its agents found, updates itself, and is kept apart from other people\'s; its own cluster starts and stops with its apps', script: 'test:mesh-live', memoryMB: WORLD_A_MB + MESH_MACHINE_MB + OTHER_MACHINE_MB, world: WORLD_A },
  { name: 'addresses through root\'s Caddy', script: 'test:routing-live', memoryMB: WORLD_A_MB, world: WORLD_A },
  { name: 'every service on root measured on loopback and relayed with its service name', script: 'test:root-metrics-live', memoryMB: WORLD_A_MB, world: WORLD_A },
  { name: 'an instance on a machine VM signs in through root', script: 'test:instance-live', memoryMB: WORLD_A_MB, world: WORLD_A, destroysWorld: true },
  { name: 'production refuses what only a dev box allows, and sees each visitor', script: 'test:hardening-live', memoryMB: 2048, runnersCanary: true },
  { name: 'a root restored from its backup on a fresh host', script: 'test:restore-live', memoryMB: LAB_ROOT_MB * 2 },
  { name: 'the release rehearsal', script: 'test:release-live', memoryMB: LAB_ROOT_MB + KOALA_MACHINE_MB, neverCarried: 'rehearses the update from the release before onto this commit, so a pass on an earlier commit says nothing of this one' },
];

export const SOAK_STEPS: GateStep[] = [...E2E_STEPS, ...RELEASE_STEPS];

export type SuiteMeasuring = { devStack: true } | { off: true } | { unmeasured: string };

export function suiteMeasuring(script: string, env: NodeJS.ProcessEnv): SuiteMeasuring {
  if (!measuring(env)) return { off: true };
  if (E2E_STEPS.some((step) => step.script === script && !step.ownKoala)) return { devStack: true };
  return { unmeasured: `${shortName(script)} runs Koala in VMs or containers of its own, whose processes are not measured, so it keeps no proof of what it runs` };
}

export const HOTFIX_STEPS: GateStep[] = [
  { name: 'typecheck', script: 'typecheck' },
];

export const HOTFIX = '--hotfix';

export type StepScope =
  | { ran: 'full'; because: string }
  | { ran: 'reaching'; since: string; files: number; of: number; failed?: string[] | undefined }
  | { ran: 'nothing'; since: string; passedAt?: string | undefined };

export interface StepPassed { name: string; script: string; minutes: number; at?: string | undefined; scope?: StepScope | undefined }

export interface StepFailed { name: string; script: string; at: string; why: string[]; files?: string[] | undefined; minutes?: number | undefined; log?: string | undefined }

export interface Passed { at: string; steps: StepPassed[]; hotfix?: true | undefined }

export interface Soaking { unit: string; began: string; watchdog?: string; ungrouped?: string; running: readonly string[] }

export interface SoakEnding { unit: string; began: string; at: string; how: 'finished' | 'failed' | 'stopped' | 'watchdog' | 'kernel' | 'memory' | 'killed' | 'unknown'; watchdog?: string; ungrouped?: string; unfinished: readonly string[] }

export interface GateRecord {
  commit: string;
  soaking?: Soaking | undefined;
  soakEndings?: SoakEnding[] | undefined;
  checked?: StepPassed[] | undefined;
  failed?: StepFailed[] | undefined;
  checks?: string[] | undefined;
  shipped?: Passed | undefined;
  soaked?: Passed | undefined;
  released?: (Passed & { version: string; previous: string }) | undefined;
}

export interface PushedGates {
  record?: GateRecord | undefined;
  parent?: GateRecord | undefined;
  onlyLedgerSinceParent: boolean;
}

export const shippedThrough = (gates: PushedGates): Passed | undefined =>
  gates.record?.shipped ?? (gates.onlyLedgerSinceParent ? gates.parent?.shipped : undefined);

export function shippedByRecord(checked: readonly StepPassed[], failed: readonly StepFailed[], at: string): { shipped: Passed } | { refused: string } {
  const lacking = SHIP_STEPS.filter((step) => !checked.some((passed) => passed.script === step.script) || failed.some((one) => one.script === step.script));
  if (lacking.length > 0) return { refused: `it has not passed ${lacking.map((step) => shortName(step.script)).join(', ')} on this commit; ship it from main's head, which runs what it lacks` };
  return { shipped: { at, steps: SHIP_STEPS.map((step) => checked.find((passed) => passed.script === step.script)!) } };
}

export function hotfixFromRecord(checked: readonly StepPassed[]): { steps: StepPassed[] } | { refused: string } {
  const typecheck = checked.find((passed) => passed.script === 'typecheck');
  if (typecheck) return { steps: [typecheck] };
  const unit = checked.find((passed) => passed.script === 'test:unit');
  if (unit) return { steps: [{ name: 'typecheck', script: 'typecheck', minutes: 0, at: unit.at }] };
  return { refused: 'it has not passed the typecheck on that commit, and a step is never run against another commit\'s files' };
}

export const soakedThrough = (gates: PushedGates): Passed | undefined =>
  gates.record?.soaked ?? (gates.onlyLedgerSinceParent ? gates.parent?.soaked : undefined);

export interface Ancestor { commit: string; record?: GateRecord | undefined }

export const newestReleasable = (newestFirst: readonly Ancestor[]): string | undefined =>
  newestFirst.find(({ record }) => record?.shipped !== undefined && record.soaked !== undefined)?.commit;

export function releaseRefusal(commit: string, gates: PushedGates, newest: string | undefined): string | undefined {
  const missing = [shippedThrough(gates) ? undefined : 'shipped', soakedThrough(gates) ? undefined : 'soaked'].filter((word) => word !== undefined);
  if (missing.length === 0) return undefined;
  const why = `${commit.slice(0, 12)} has not ${missing.join(' or ')}, and a release is cut only from a commit that passed ship and the soak.`;
  return newest === undefined
    ? `${why} No commit on main has done both yet; the soak runs each night on the head of main`
    : `${why} The newest commit on main that did both is ${newest.slice(0, 12)}: npm run release -- --commit ${newest}`;
}

export interface StepBase { commit: string; passedAt: string | undefined; failedFiles?: string[] }

export type StepBaseFound = { base: StepBase } | { none: string };

const TEST_FILE = /\.(test\.(ts|tsx|mjs)|bats)$/;

function failedBase(step: GateStep, commit: string, failed: StepFailed): StepBaseFound {
  if (!GATHERING.includes(step.script)) return { none: `${shortName(step.script)} failed on ${commit.slice(0, 12)}, its last run, and a failure is never carried` };
  const files = failed.files ?? [];
  if (files.length === 0 || !files.every((file) => TEST_FILE.test(file))) return { none: `${shortName(step.script)} failed on ${commit.slice(0, 12)} naming no test file that failed, and a failure is never carried` };
  return { base: { commit, passedAt: undefined, failedFiles: files } };
}

export function stepBases(steps: readonly GateStep[], ancestors: readonly Ancestor[]): Record<string, StepBaseFound> {
  const bases: Record<string, StepBaseFound> = {};
  for (const step of steps) {
    bases[step.script] = { none: `no ancestor of this commit passed ${shortName(step.script)}` };
    for (const { commit, record } of ancestors) {
      const passed = record?.checked?.find((one) => one.script === step.script) ?? record?.shipped?.steps.find((one) => one.script === step.script);
      if (passed) {
        bases[step.script] = { base: { commit, passedAt: passed.at ?? record?.shipped?.at } };
        break;
      }
      const failed = record?.failed?.find((one) => one.script === step.script);
      if (failed) {
        bases[step.script] = failedBase(step, commit, failed);
        break;
      }
    }
  }
  return bases;
}

export interface SuitePlacing { imports: readonly string[]; proof: { ran: readonly string[] } | { none: string } }

export interface StepPlacing {
  base: StepBase;
  changed: readonly string[];
  tiers?: { full: true; because: string } | { full: false; files: number; of: number };
  suite?: SuitePlacing;
  shellReaders?: Readonly<Record<string, readonly string[]>>;
}

const CODE_FILE = /\.(ts|tsx|mts|mjs|js|cjs)$/;
const WORKSPACE_FOLDER = /^(apps|packages)\/[^/]+\//;
const TIER_TEST_FILE = /\.test\.(ts|tsx|mjs)$|\.bats$/;

const GATHER_SCRIPT = 'test:integration:coupled';

const REPO_CONFIG: readonly { path: RegExp; readBy: readonly string[] }[] = [
  { path: /^\.gitleaksignore$/, readBy: [] },
  { path: /(^|\/)\.gitignore$/, readBy: [] },
  { path: /^\.graphifyignore$/, readBy: [] },
  { path: /^\.notes\.txt$/, readBy: [] },
  { path: /^\.(vscode|agents|hermes|opencode)\//, readBy: [] },
  { path: /^\.claude\//, readBy: ['test:unit', GATHER_SCRIPT] },
  { path: /^\.githooks\//, readBy: [GATHER_SCRIPT] },
  { path: /^\.github\//, readBy: ['test:unit', GATHER_SCRIPT] },
  { path: /(^|\/)eslint\.config\.[a-z]+$/, readBy: ['lint'] },
];

export const readersOf = (path: string): readonly string[] | undefined => REPO_CONFIG.find((config) => config.path.test(path))?.readBy;

const readBy = (script: string, path: string): boolean => readersOf(path)?.includes(script) ?? true;

export const voidedBy = (script: string, changed: readonly string[]): string[] => changed.filter((path) => readBy(script, path));

const VOID_NAMED = 8;

export function voidSaid(step: GateStep, changed: readonly string[], when: 'before' | 'while'): string | undefined {
  const read = voidedBy(step.script, changed);
  if (read.length === 0) return undefined;
  const named = `${read.slice(0, VOID_NAMED).join(', ')}${read.length > VOID_NAMED ? ', …' : ''}`;
  const short = step.script.replace(/^test:/, '');
  const one = read.length === 1;
  return when === 'while'
    ? `${named} changed in the checkout while ${step.name} ran, and ${short} reads ${one ? 'it' : 'them'}, so what it tested is not this commit; it runs again once the checkout is back`
    : `not run: ${named} ${one ? 'is' : 'are'} not as this commit has ${one ? 'it' : 'them'}, and ${short} reads ${one ? 'it' : 'them'}, so a run would not test this commit; it runs once the checkout is back`;
}

export function voidedResults<T extends { step: GateStep; passed: boolean; notRun?: string }>(finished: readonly T[], changed: readonly string[]): Array<T & { voided?: string }> {
  return finished.map((result) => {
    const voided = result.notRun === undefined ? voidSaid(result.step, changed, 'while') : undefined;
    return voided === undefined ? result : { ...result, passed: false, voided };
  });
}

export const readByGather =(paths: readonly string[]): string[] => paths.filter((path) => !LEDGER_FILES.includes(path) && readBy(GATHER_SCRIPT, path));

export const SHELL_SCRIPT = /^scripts\/.*\.sh$/;

export const LIVE_SUITE = /^tests\/[^/]+-live\.ts$/;

const REGISTER_FILES = ['tests/alignment/decisions.ts', 'tests/alignment/answers.ts', 'tests/alignment/v1-flows.ts'];
const NAMES_ONLY = new Set([...LEDGER_FILES, ...REGISTER_FILES, 'dependencies.pins.json']);
export const ONLY_NAMES = (file: string): boolean => file.endsWith('.md') || NAMES_ONLY.has(file) || /^docker-compose\.[^/]*\.ya?ml$/.test(file);
const JUDGED_CODE = /\.(ts|tsx|mts|cts|js|mjs|cjs)$/;
const basenameOf =(path: string): string => path.slice(path.lastIndexOf('/') + 1);

function runsIt(file: string, name: string, read: (file: string) => string): boolean {
  if (TIER_TEST_FILE.test(file)) return true;
  if (file.endsWith('.sh')) return shellRuns(read(file), name);
  if (JUDGED_CODE.test(file)) return codeRuns(file, read(file), name);
  return true;
}

export function scriptReaders(script: string, referencing: (literal: string) => readonly string[], read: (file: string) => string): { scripts: string[]; readers: string[] } {
  const scripts = [script];
  const readers = new Set<string>();
  for (let at = 0; at < scripts.length; at += 1) {
    const name = basenameOf(scripts[at]!);
    for (const file of referencing(name)) {
      if (scripts.includes(file) || ONLY_NAMES(file) || !runsIt(file, name, read)) continue;
      if (SHELL_SCRIPT.test(file)) {
        if (!scripts.includes(file)) scripts.push(file);
      } else {
        readers.add(file);
      }
    }
  }
  return { scripts: [...scripts].sort(), readers: [...readers].sort() };
}

function shellReachedBy(path: string, readers: readonly string[], suite: SuitePlacing): string | undefined {
  if (readers.length === 0) return `${path}, which no file runs, changed`;
  for (const reader of readers) {
    if (suite.imports.includes(reader)) return `${path}, which ${reader} runs, changed`;
    if (reader.startsWith('tests/') || TIER_TEST_FILE.test(reader)) continue;
    const folder = WORKSPACE_FOLDER.exec(reader)?.[0];
    if (!CODE_FILE.test(reader) || !folder) return `${path}, which ${reader} runs, changed, a file no proof places`;
    if ('none' in suite.proof) return `${path}, which ${reader} runs, changed, and ${suite.proof.none}`;
    if (suite.proof.ran.includes(reader)) return `${path}, which ${reader} runs, changed`;
    if (!suite.proof.ran.some((ran) => ran.startsWith(folder))) return `${path}, which ${reader} runs, changed, a file no proof places`;
  }
  return undefined;
}

function suiteReachedBy(path: string, suite: SuitePlacing, since: string, shellReaders: Readonly<Record<string, readonly string[]>> | undefined, canary: boolean): string | undefined {
  if (RUNNERS.includes(path)) return canary ? `${path} changed; runs as the runner's canary` : undefined;
  if (suite.imports.includes(path)) return `${path}, which it runs, changed`;
  const readers = shellReaders?.[path];
  if (SHELL_SCRIPT.test(path) && readers) return shellReachedBy(path, readers, suite);
  if (path.startsWith('tests/') || TIER_TEST_FILE.test(path)) return undefined;
  if ('none' in suite.proof) return `${path} changed, and ${suite.proof.none}`;
  if (suite.proof.ran.includes(path)) return `${path}, which it ran on ${since.slice(0, 12)}, changed`;
  const folder = WORKSPACE_FOLDER.exec(path)?.[0];
  if (CODE_FILE.test(path) && folder && suite.proof.ran.some((ran) => ran.startsWith(folder))) return undefined;
  return `${path} is not code its kept proof measured`;
}

const WHOLE_STEPS: readonly string[] = [...UNIT_STEPS, ...LAYER_STEPS].map((step) => step.script);

export const isWhole = (step: GateStep): boolean => WHOLE_STEPS.includes(step.script);

export function scopeOfStep(step: GateStep, placing: StepPlacing | { none: string }): StepScope {
  if (isWhole(step)) return { ran: 'full', because: `${shortName(step.script)} takes the whole checkout every time` };
  if (step.neverCarried) return { ran: 'full', because: `${shortName(step.script)} ${step.neverCarried}` };
  if ('none' in placing) return { ran: 'full', because: placing.none };
  const since = placing.base.commit;
  const nothing: StepScope = { ran: 'nothing', since, passedAt: placing.base.passedAt };
  if (GATHERING.includes(step.script)) {
    const tiers = placing.tiers;
    if (tiers === undefined) return { ran: 'full', because: 'the coupler made no plan of the tier test files the change reaches' };
    if (tiers.full) return { ran: 'full', because: tiers.because };
    const failed = placing.base.failedFiles;
    if (failed) return { ran: 'reaching', since, files: tiers.files, of: tiers.of, failed };
    return tiers.files === 0 ? nothing : { ran: 'reaching', since, files: tiers.files, of: tiers.of };
  }
  const suite = placing.suite;
  if (!suite) return { ran: 'full', because: `nothing is known of what ${shortName(step.script)} runs` };
  const placed = placing.changed.filter((path) => !LEDGER_FILES.includes(path) && !path.endsWith('.md') && readBy(step.script, path));
  const because = placed.map((path) => suiteReachedBy(path, suite, since, placing.shellReaders, step.runnersCanary === true)).find((reason) => reason !== undefined);
  return because === undefined ? nothing : { ran: 'full', because };
}

export const passedUnchanged = (steps: readonly GateStep[], scopes: Readonly<Record<string, StepScope>>, checked: readonly StepPassed[], at: string): StepPassed[] =>
  steps
    .filter((step) => scopes[step.script]?.ran === 'nothing' && !checked.some((passed) => passed.script === step.script))
    .map((step) => ({ name: step.name, script: step.script, minutes: 0, at, scope: scopes[step.script] }));

export const argsOfStep =(step: GateStep, scope: StepScope | undefined): string[] | undefined =>
  GATHERING.includes(step.script) && scope?.ran === 'reaching' ? ['run', 'coverage:gaps', '--silent', '--', '--since', scope.since, ...(scope.failed ? ['--also', scope.failed.join(',')] : [])] : undefined;

export const scopeSaid = (scope: StepScope): string => {
  if (scope.ran === 'full') return `ran in full: ${scope.because}`;
  if (scope.ran === 'reaching' && scope.failed) return `ran ${scope.files} of ${scope.of} files: the ${scope.failed.length} that failed on ${scope.since.slice(0, 12)} and those the change since reaches`;
  if (scope.ran === 'reaching') return `ran ${scope.files} of ${scope.of} files reaching the change since ${scope.since.slice(0, 12)}`;
  return `nothing it covers changed since ${scope.since.slice(0, 12)}, ${scope.passedAt ? `passed there at ${scope.passedAt}` : 'where it passed'}`;
};

export const failedThrough = (gates: PushedGates): StepFailed[] => {
  const passed = checkedThrough(gates).map((step) => step.script);
  const failed = [...(gates.record?.failed ?? []), ...(gates.onlyLedgerSinceParent ? gates.parent?.failed ?? [] : [])];
  return failed.filter((step, index) => !passed.includes(step.script) && failed.findIndex((one) => one.script === step.script) === index);
};

export const failuresSaid = (failed: readonly StepFailed[], before: string): string => [
  `${failed.length} step${failed.length === 1 ? '' : 's'} failed; each is still to pass before ${before}:`,
  ...failed.flatMap((step) => (step.why.length === 0
    ? [`  ✗ ${step.name} (npm run ${step.script}): see its output above`]
    : [`  ✗ ${step.name} (npm run ${step.script}):`, ...step.why.flatMap((said) => said.split('\n')).map((line) => `      ${line}`)])),
].join('\n');

type FailuresByTest = Readonly<Partial<Record<string, readonly { at: string; why?: string | undefined }[]>>>;

export const failedFilesDuring = (before: FailuresByTest, after: FailuresByTest): string[] =>
  Object.entries(after).filter(([test, failures = []]) => failures.length > (before[test]?.length ?? 0)).map(([test]) => test).sort();

export const failedDuring =(before: FailuresByTest, after: FailuresByTest): string[] =>
  Object.entries(after).flatMap(([test, failures = []]) => failures.slice(before[test]?.length ?? 0).map((failure) => `${test}: ${failure.why ?? 'failed'}`));

export type StepOutcome ={ passed: StepPassed } | { failed: StepFailed };

export interface InOrder { passed: StepPassed[]; failed: StepFailed[]; stopped?: string }

export function ranInOrder(steps: readonly GateStep[], runOne: (step: GateStep, index: number) => StepOutcome, stopAtFirst = false): InOrder {
  const done: InOrder = { passed: [], failed: [] };
  for (const [index, step] of steps.entries()) {
    const outcome = runOne(step, index);
    if ('passed' in outcome) {
      done.passed.push(outcome.passed);
      continue;
    }
    done.failed.push(outcome.failed);
    const stopped = stoppedBy(step) ?? (stopAtFirst ? `${step.name} failed, and this run stops at its first failure` : undefined);
    if (stopped) return { ...done, stopped };
  }
  return done;
}

export const stoppedBy = (step: GateStep): string | undefined =>
  step.stopsRun === undefined ? undefined : `${step.name} failed, and ${step.stopsRun}, so the run stops here`;

export function pushRefusal(ref: string, gates: PushedGates): string | undefined {
  if (ref === 'refs/heads/main') {
    if (shippedThrough(gates)) return undefined;
    return 'main takes only a commit that passed `npm run ship`, which runs the first two gates and pushes it for you. Use `git push --no-verify` only if you mean to push it untested.';
  }
  const tag = /^refs\/tags\/(v.+)$/.exec(ref)?.[1];
  if (tag) {
    if (gates.record?.released?.version === tag) return undefined;
    return `the tag ${tag} names a commit that never passed \`npm run release\`, which signs only a commit that passed ship and the soak, and makes the tag itself.`;
  }
  return undefined;
}

export function ignoredRefusal(ignored: readonly string[]): string | undefined {
  if (ignored.length === 0) return undefined;
  const shown = ignored.slice(0, 10).join(', ');
  const more = ignored.length > 10 ? ` and ${ignored.length - 10} more` : '';
  const what = ignored.length === 1 ? 'a file .gitignore lists' : `${ignored.length} files .gitignore lists`;
  return `it carries ${what}, the way the dev box's Infisical keys were once published: ${shown}${more}. Untrack them with \`git rm --cached\`, or give one that belongs in git an exception in .gitignore.`;
}

export const NO_COMMIT = '0000000000000000000000000000000000000000';

export const pushedRange = (remoteSha: string | undefined, localSha: string): string =>
  remoteSha && remoteSha !== NO_COMMIT ? `${remoteSha}..${localSha}` : `${localSha} --not --remotes=origin`;

export const leaksRefusal = (findings: string | undefined): string | undefined =>
  findings ? `Gitleaks finds what looks like a secret in the commits it carries (values redacted):\n${findings}\nTake it out of those commits, or, when it is a test's made-up value, add the finding's fingerprint to .gitleaksignore.` : undefined;

interface OsvFinding { package: { name: string; version: string }; dependency_groups?: string[]; vulnerabilities?: OsvVulnerability[] }
interface OsvVulnerability { id: string; affected?: { package?: { name?: string }; ranges?: { events?: { fixed?: string }[] }[] }[] }

const fixedVersionsOf = (vulnerability: OsvVulnerability, name: string): string[] =>
  (vulnerability.affected ?? [])
    .filter((affected) => affected.package?.name === name)
    .flatMap((affected) => affected.ranges ?? [])
    .flatMap((range) => range.events ?? [])
    .flatMap((event) => (event.fixed ? [event.fixed] : []));

export const productionVulnerabilities = (report: unknown): Vulnerability[] =>
  ((report as { results?: { packages?: OsvFinding[] }[] } | undefined)?.results ?? [])
    .flatMap((result) => result.packages ?? [])
    .filter((found) => !devOnly({ dependencyGroups: found.dependency_groups }))
    .flatMap((found) => (found.vulnerabilities ?? []).map((vulnerability) => ({
      id: vulnerability.id,
      name: found.package.name,
      version: found.package.version,
      fixed: fixedVersionsOf(vulnerability, found.package.name),
    })));

export const takeNowLines = (due: readonly JudgedVulnerability[]): string[] =>
  due.map(({ vulnerability, fix, publishedAt }) => {
    const where = `${vulnerability.name}@${vulnerability.version}: https://osv.dev/${vulnerability.id}`;
    if (!fix) return `${where} (no fixed version yet): add its id to osv-scanner.toml with why it stays`;
    if (!publishedAt) return `${where} (fixed in ${fix}; its publish date could not be read): npm run deps:update -- ${vulnerability.name}`;
    return `${where} (fixed in ${fix}, published ${publishedAt.slice(0, 10)}): npm run deps:update -- ${vulnerability.name}`;
  });

export const waitingLines = (waiting: readonly JudgedVulnerability[]): string[] =>
  waiting.map(({ vulnerability, fix, takeOn }) => `${vulnerability.name}@${vulnerability.version}: https://osv.dev/${vulnerability.id}, fixed in ${fix}, which can be taken on ${takeOn}`);

export const TAG_SIGNATURE = /^(Shipped and released|Hotfix released) from /m;

export const RELEASE_SIGNERS = 'scripts/root-node/release-signers';

export const unsignedTagRefusal = (tag: string, problem: string | undefined): string | undefined =>
  problem ? `root would refuse ${tag}: ${problem}. \`npm run release\` signs the tag with your release key.` : undefined;

export function signingKeyProblem(keyPath: string, publicKey: string | undefined, previous: string, signers: string | undefined, pinned: string): string | undefined {
  if (!publicKey) return `there is no release key at ${keyPath} (no ${keyPath}.pub). Make one with \`ssh-keygen -t ed25519 -f ${keyPath}\`, or point KOALA_RELEASE_KEY at yours`;
  const material = publicKey.trim().split(/\s+/).slice(0, 2).join(' ');
  const trusted = `${signers ?? ''}\n${pinned}`.split('\n').some((line) => !line.trimStart().startsWith('#') && line.includes(material));
  return trusted ? undefined : `${keyPath} is not in ${previous}'s ${RELEASE_SIGNERS} nor pinned in ${VERIFY_RELEASE}, so the Release workflow and root would refuse what it signs. A new key is trusted through a release (add its public half to ${RELEASE_SIGNERS} beside a key already trusted, release that signed with the trusted key, then sign with the new one) or by the owner pinning it in ${VERIFY_RELEASE} and install-root.sh`;
}

export const VERIFY_RELEASE = 'scripts/root-node/verify-release.sh';

export const pinnedSigners = (verifier: string): string =>
  /^PINNED_SIGNERS='([^']*)'$/m.exec(verifier)?.[1] ?? '';

const SIGNER_KEY = /(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp\d+|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com) ([A-Za-z0-9+/=]+)/;

export function signerFingerprints(signers: string): string[] {
  return signers.split('\n')
    .filter((line) => !line.trimStart().startsWith('#'))
    .map((line) => SIGNER_KEY.exec(line)?.[1])
    .filter((blob): blob is string => blob !== undefined)
    .map((blob) => `SHA256:${createHash('sha256').update(Buffer.from(blob, 'base64')).digest('base64').replace(/=+$/, '')}`);
}

export const installerSigners = (installer: string): string[] =>
  (/^TRUSTED_SIGNERS="([^"]*)"$/m.exec(installer)?.[1] ?? '').split(' ').filter(Boolean);

export function tagMessage(version: string, commit: string, previous: string, steps: readonly StepPassed[], hotfix: boolean): string {
  const ran = steps.map((step) => step.script.replace(/^test:/, '')).join(', ');
  return hotfix
    ? `${version}\n\nHotfix released from ${commit.slice(0, 12)} after ${previous} without the gates: ${ran} and the image build.`
    : `${version}\n\nShipped and released from ${commit.slice(0, 12)} after ${previous}: ${ran}.`;
}

export function nextVersion(today: string, tags: readonly string[]): string {
  const base = `v${today.slice(0, 10).replaceAll('-', '.')}`;
  if (!tags.includes(base)) return base;
  for (let n = 2; ; n += 1) if (!tags.includes(`${base}-${n}`)) return `${base}-${n}`;
}

export function changedBesidesLedger(porcelain: string): string[] {
  return porcelain
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => {
      const path = line.slice(3);
      const renamed = path.indexOf(' -> ');
      return renamed >= 0 ? path.slice(renamed + 4) : path;
    })
    .filter((path) => !LEDGER_FILES.includes(path));
}

export const checkedThrough = (gates: PushedGates): StepPassed[] => {
  const found: StepPassed[] = [];
  for (const step of [...(gates.record?.checked ?? []), ...(gates.onlyLedgerSinceParent ? gates.parent?.checked ?? [] : [])]) {
    if (!found.some((passed) => passed.script === step.script)) found.push(step);
  }
  return found;
};

export const GATED_STEPS: readonly GateStep[] = [...SHIP_STEPS, ...SOAK_STEPS];

export const RUNNERS = [
  'tests/lib/run-live.ts',
  'tests/lib/run-live-signals.ts',
  'tests/lib/vm-rounds.ts',
  'tests/lib/gates.ts',
  'tests/lib/gate-runs.ts',
  'tests/ship.ts',
  'tests/soak.ts',
  'tests/release.ts',
];
export const suiteFileOf = (script: string): string | undefined => (/^test:.+-live$/.test(script) ? `tests/${shortName(script)}.ts` : undefined);

export const LOWER_STEPS: readonly GateStep[] = [...UNIT_STEPS, ...INTEGRATION_STEPS, ...LAYER_STEPS];

const uncommittedRefusal = (script: string, uncommitted: readonly string[]): string | undefined =>
  RELEASE_STEPS.some((step) => step.script === script) && uncommitted.length > 0
    ? `${shortName(script)} is a VM suite and runs on a commit, and this checkout carries what is not committed: ${uncommitted.join(', ')}`
    : undefined;

export const startedByGate = (env: NodeJS.ProcessEnv): boolean => env.KOALA_GATE_FAILURES !== undefined;

export type SuiteStart = { refused: string } | { alone: string } | { said?: string };

export function suiteStart(script: string, commit: string, gates: PushedGates, uncommitted: readonly string[], by: { byGate: boolean; binaries: readonly string[] }): SuiteStart {
  if (by.byGate) {
    const refused = vmSuiteRefusal(script, commit, gates, uncommitted);
    if (refused) return { refused };
    const said = lowerFailures(script, commit, gates);
    return said ? { said } : {};
  }
  const dirty = uncommittedRefusal(script, uncommitted);
  if (dirty) return { refused: dirty };
  const passed = checkedThrough(gates).map((step) => step.script);
  const lacking = LOWER_STEPS.filter((step) => !passed.includes(step.script));
  if (lacking.length === 0) return {};
  const suite = shortName(script);
  if (by.binaries.length === 0 && lacking.some((step) => step.stopsRun)) return { refused: `${suite} runs the pinned binaries, which have not been fetched into bin on this checkout: run npm run setup:binaries` };
  return { alone: `${suite} runs alone on ${commit.slice(0, 12)}: ${lacking.map((step) => step.name).join('; ')} ${lacking.length === 1 ? 'has' : 'have'} not passed on it, so this run proves ${suite} alone. A pass is kept in tests/LAST-PASSED.md as run alone and counts toward no ship, soak or release, which run every layer on the commit they judge` };
}

export function vmSuiteRefusal(script: string, commit: string, gates: PushedGates, uncommitted: readonly string[]): string | undefined {
  if (!RELEASE_STEPS.some((step) => step.script === script)) return undefined;
  const suite = shortName(script);
  const dirty = uncommittedRefusal(script, uncommitted);
  if (dirty) return dirty;
  const ran = [...checkedThrough(gates), ...failedThrough(gates)].map((step) => step.script);
  const missing = LOWER_STEPS.filter((step) => !ran.includes(step.script));
  if (missing.length === 0) return undefined;
  return `${suite} is a VM suite, the top layer, and runs only once every layer below it passed on ${commit.slice(0, 12)}: ${missing.map((step) => step.name).join('; ')} have not. On main at this commit, run ${missing.map((step) => `npm run gate -- ${shortName(step.script)}`).join(', then ')}`;
}

export function lowerFailures(script: string, commit: string, gates: PushedGates): string | undefined {
  const failed = failedThrough(gates).filter((step) => LOWER_STEPS.some((lower) => lower.script === step.script));
  if (failed.length === 0) return undefined;
  return `${shortName(script)} runs though ${failed.map((step) => step.script).join(', ')} failed on ${commit.slice(0, 12)}, so every failure is gathered in one run; the commit cannot ship or release until ${failed.length === 1 ? 'it passes' : 'they pass'}`;
}

export const CHECKS_STEP = 'test:checks-live';

export { checksToRun } from './checks-to-run.js';

export const unmetNeeds = (steps: readonly GateStep[]): string | undefined => {
  for (const [at, step] of steps.entries()) {
    for (const need of step.needs ?? []) {
      if (steps.slice(0, at).some((before) => before.provides?.includes(need))) continue;
      const provider = steps.slice(at + 1).find((after) => after.provides?.includes(need));
      return `${step.name} (npm run ${step.script}) needs the ${need}, which no step before it provides${provider ? `: ${provider.name} provides it` : ', and no step provides it'}`;
    }
  }
  return undefined;
};

const withWhatTheyNeed = (steps: readonly GateStep[], toRun: readonly GateStep[]): GateStep[] => {
  const needed = new Set(toRun.flatMap((step) => step.needs ?? []));
  return steps.filter((step) => toRun.includes(step) || (step.provides ?? []).some((provided) => needed.has(provided)));
};

export const shipRun = (steps: readonly GateStep[], checked: readonly StepPassed[], only: string | undefined, failed: readonly StepFailed[]): { steps: GateStep[] } | { refused: string } => {
  if (only === undefined) return { steps: withWhatTheyNeed(steps, stillToRun(steps, checked)) };
  const at = steps.findIndex((step) => step.script === only || shortName(step.script) === only);
  if (at < 0) return { refused: `ship has no step ${only}; its steps are ${steps.map((step) => shortName(step.script)).join(', ')}` };
  const step = steps[at]!;
  if (LAYER_STEPS.some((layer) => layer.script === step.script)) {
    const missing = stillToRun(steps.slice(0, at).filter((before) => GATHERING.includes(before.script) && !failed.some((one) => one.script === before.script)), checked);
    if (missing.length > 0) return { refused: `the coupling rules judge what the unit and integration tiers gathered on this commit, and ${missing.map((left) => shortName(left.script)).join(', ')} ${missing.length === 1 ? 'has' : 'have'} not run on it yet` };
  }
  return { steps: [step] };
};

export const stepFailed = (step: GateStep, minutes: number): string =>
  `this commit failed its test step ${step.name} after ${minutes} min (npm run ${step.script}); the dev stack is not what failed`;

export const stillToRun = (steps: readonly GateStep[], checked: readonly StepPassed[]): GateStep[] =>
  steps.filter((step) => !checked.some((passed) => passed.script === step.script));

export const soakRun = (checked: readonly StepPassed[]): { lower: GateStep[]; live: GateStep[]; vm: GateStep[] } =>
  ({ lower: stillToRun(LOWER_STEPS, checked), live: stillToRun(E2E_STEPS, checked), vm: stillToRun(RELEASE_STEPS, checked) });

export interface StepBook { kept: StepPassed[]; failed: StepFailed[] }

export function bookingHooks(book: StepBook, scopes: Readonly<Record<string, StepScope>>, write: (book: StepBook) => void): { onPass: (ran: StepPassed) => void; onFail: (failed: StepFailed) => void } {
  return {
    onPass: (ran) => {
      const scope = scopes[ran.script];
      const passed = scope ? { ...ran, scope } : ran;
      book.kept = [...book.kept.filter((step) => step.script !== passed.script), passed];
      book.failed = book.failed.filter((failed) => failed.script !== passed.script);
      write(book);
    },
    onFail: (failed) => {
      book.failed = [...book.failed.filter((one) => one.script !== failed.script), failed];
      write(book);
    },
  };
}

export function roundsOf<T extends { memoryMB?: number | undefined; alone?: true | undefined }>(items: readonly T[], availableMB: number, beside = Infinity): T[][] {
  const rounds: T[][] = items.filter((item) => item.alone).map((item) => [item]);
  const waiting = items.filter((item) => !item.alone).sort((a, b) => (b.memoryMB ?? 0) - (a.memoryMB ?? 0));
  while (waiting.length) {
    const round: T[] = [];
    let left = availableMB;
    for (let i = 0; i < waiting.length;) {
      const item = waiting[i]!;
      const needs = item.memoryMB ?? 0;
      if ((needs <= left && round.length < beside) || round.length === 0) {
        round.push(item);
        left -= needs;
        waiting.splice(i, 1);
      } else {
        i += 1;
      }
    }
    rounds.push(round);
  }
  return rounds;
}

export interface RoundEntry { steps: GateStep[]; memoryMB?: number; alone?: true; world?: string }

export function roundEntriesOf(steps: readonly GateStep[]): RoundEntry[] {
  const entries: RoundEntry[] = [];
  for (const step of steps) {
    const shared = step.world === undefined ? undefined : entries.find((entry) => entry.world === step.world);
    if (shared) {
      const destroyer = shared.steps.find((before) => before.destroysWorld);
      if (destroyer) throw new Error(`${shortName(step.script)} cannot follow ${shortName(destroyer.script)} in world ${step.world}, because ${shortName(destroyer.script)} destroys that world`);
      shared.steps.push(step);
      shared.memoryMB = Math.max(shared.memoryMB ?? 0, step.memoryMB ?? 0);
      continue;
    }
    entries.push({ steps: [step], ...(step.memoryMB === undefined ? {} : { memoryMB: step.memoryMB }), ...(step.alone ? { alone: step.alone } : {}), ...(step.world === undefined ? {} : { world: step.world }) });
  }
  return entries;
}

export const memoryOfRound = (round: readonly RoundEntry[]): number => round.reduce((sum, entry) => sum + (entry.memoryMB ?? 0), 0);

export const FROM_CANDIDATE = '--from-candidate';

export function memoryForSuite(suite: string, env: NodeJS.ProcessEnv, args: readonly string[]): number {
  if (env[WORLD_A_VARIABLE] !== undefined || args.includes(FROM_CANDIDATE)) return 0;
  return RELEASE_STEPS.find((step) => shortName(step.script) === suite)?.memoryMB ?? 0;
}

export const roundsSaid =(rounds: readonly (readonly RoundEntry[])[]): string =>
  rounds.map((round) => round.map((entry) => {
    const suites = entry.steps.map((step) => shortName(step.script));
    return entry.world === undefined ? suites.join(' + ') : `world ${entry.world} (${suites.join(', ')})`;
  }).join(' + ')).join(' → ');

export const WORLD_A_RECORDED = /^world A is recorded at (\S+)$/;

export function nextInWorld(entry: RoundEntry, done: readonly { step: GateStep; passed: boolean }[], unbuilt?: string): { step: GateStep; notRun?: string } | undefined {
  const step = entry.steps.find((one) => !done.some((ran) => ran.step.script === one.script));
  if (!step) return undefined;
  if (unbuilt !== undefined) return { step, notRun: `world ${entry.world} could not be built: ${unbuilt}` };
  const failed = done.find((ran) => !ran.passed);
  return failed ? { step, notRun: `${shortName(failed.step.script)} failed on world ${entry.world} before it, so world ${entry.world} is not as ${shortName(step.script)} expects` } : { step };
}

export const onlyLedger = (changed: readonly string[]): boolean => changed.length > 0 && changed.every((path) => LEDGER_FILES.includes(path));
