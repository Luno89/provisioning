import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { git, gitOut, readRecord, writeRecord } from './gate-records.js';
import { here } from './processes.js';
import { appendFileSync, closeSync, createWriteStream, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { failedSaid, overBudgetIn, timingKept, timingSaid, WORST_SHOWN } from './run-summary.js';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { changedBesidesLedger, failedDuring, failedFilesDuring, judgeVulnerabilities, LEDGER_FILES, memoryOfRound, nextInWorld, onlyLedger, ranInOrder, RELEASE_SIGNERS, roundsSaid, shortName, stepFailed, unmetNeeds, voidedResults, voidSaid, type InOrder, type JudgedVulnerability, type StepFailed, WORLD_A, WORLD_A_RECORDED, type GateStep, type RoundEntry, type PushedGates, type StepPassed, productionVulnerabilities, type Vulnerability } from './gates.js';
import { minutesSince } from './app-image.js';
import { gatesDir, WORLD_A_VARIABLE } from './suite-contract.js';
import { auditFileOf, auditHolds, FAILURES_FILE, ledgerCheckout, owedAudits, type Failures } from './audits.js';
import { DEV_OWNER_FILE, devKoalaCheckout, devKoalaRevision, devOwnerSignIn, devRootApi } from './dev-stack.js';
import { DEV_UP_STEP, devStackProblemOf, devStackState, devStepOf, provisioningFailed, type DevStackLooks } from './dev-stack-state.js';
import { devFile } from './dev-temporal.js';
import { keepTimings, slowerThanUsual, trimTimings } from './timings.js';
import { timingRecordOf } from './timing-record.js';
import { EVIDENCE_VARIABLE } from './failure-evidence.js';
import { endedFooter, runs } from './running-logs.js';
import { showGrowing } from './show-growing.js';
import { MEASURED_STACK } from './e2e-env.js';
import { MemoryShortError, refuseWithoutRoom, roomInMemory } from '../tiers/room.js';
import { GATE_BRANCH, GATE_FAILURES } from '../tiers/stuck-verdicts.js';
import { saidBeside, STOP_AT_FIRST } from './at-once.js';
import { watchQuiet } from './quiet-watch.js';
import { branchOf } from './standing.js';
import { urlsHidden } from './shown-url.js';
import { untilFileSays } from '@koala/environments/testing/watch-file';

export { commitLedger } from './gate-records.js';
export { git, readRecord, writeRecord };

export function timingsFileOf(repo: string): string {
  mkdirSync(gatesDir(repo), { recursive: true });
  return timingRecordOf(repo);
}

const timingEnv = (repo: string, commit: string): Record<string, string> => ({ KOALA_GATE_TIMINGS: timingsFileOf(repo), KOALA_GATE_COMMIT: commit, [GATE_BRANCH]: branchOf(repo) });

export const gateEnv = (repo: string, commit: string): Record<string, string> =>
  ({ KOALA_GATE_COMMIT: commit, [GATE_BRANCH]: branchOf(repo), [GATE_FAILURES]: join(ledgerCheckout(repo), FAILURES_FILE) });

export const TIMING_LINES = 'timings.txt';

export function timingOf(repo: string, commit: string, logs: string): string[] {
  const slower = slowerThanUsual(trimTimings(timingsFileOf(repo)), commit);
  const said = existsSync(logs) ? readdirSync(logs).filter((name) => name.endsWith('.log')).sort().map((name) => readFileSync(join(logs, name), 'utf8')) : [];
  const over = overBudgetIn(said);
  if (over.length === 0 && slower.length === 0) return [];
  mkdirSync(logs, { recursive: true });
  const kept = join(logs, TIMING_LINES);
  writeFileSync(kept, timingKept(over, slower));
  return timingSaid(over, slower, kept, WORST_SHOWN);
}

export function codeCommitOf(repo: string, commit: string): string {
  let at = commit;
  for (;;) {
    let parent: string | undefined;
    try { parent = git(repo, ['rev-parse', '--verify', '--quiet', `${at}^`]); } catch { parent = undefined; }
    if (!parent) return at;
    if (!onlyLedger(git(repo, ['diff', '--name-only', parent, at]).split('\n').filter(Boolean))) return at;
    at = parent;
  }
}

export function pushedGates(repo: string, commit: string): PushedGates {
  const code = codeCommitOf(repo, commit);
  if (code !== commit) return { record: readRecord(repo, commit), parent: readRecord(repo, code), onlyLedgerSinceParent: true };
  let parent: string | undefined;
  try { parent = git(repo, ['rev-parse', '--verify', '--quiet', `${commit}^`]); } catch { parent = undefined; }
  return { record: readRecord(repo, commit), parent: parent ? readRecord(repo, parent) : undefined, onlyLedgerSinceParent: false };
}

export function ignoredIn(repo: string, commit: string): string[] {
  const paths = execFileSync('git', ['ls-tree', '-r', '-z', '--name-only', commit], { cwd: repo, maxBuffer: 256 * 1024 * 1024 });
  const checked = spawnSync('git', ['check-ignore', '--no-index', '--stdin', '-z'], { cwd: repo, input: paths, maxBuffer: 256 * 1024 * 1024 });
  if (checked.status !== 0 && checked.status !== 1) throw new Error(`git check-ignore failed: ${checked.stderr.toString().trim()}`);
  return checked.stdout.toString().split('\0').filter(Boolean);
}

export function leaksIn(repo: string, range: string): string | undefined {
  const tool = ciTool(repo, 'gitleaks');
  const scan = spawnSync(tool, ['git', `--log-opts=${range}`, '--redact', '--no-banner', '--verbose', '--no-color', '--exit-code', '3', '.'], { cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (scan.status === 0) return undefined;
  if (scan.status === 3) return scan.stdout.trim();
  throw new Error(`gitleaks could not scan ${range}: ${scan.stderr.trim()}`);
}

export function vulnerabilitiesIn(repo: string): Vulnerability[] {
  const tool = ciTool(repo, 'osv-scanner');
  const scan = spawnSync(tool, ['scan', 'source', '--lockfile=package-lock.json', '--config=osv-scanner.toml', '--format=json'], { cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (scan.status !== 0 && scan.status !== 1) throw new Error(`osv-scanner could not scan package-lock.json: ${scan.stderr.trim()}`);
  return productionVulnerabilities(JSON.parse(scan.stdout));
}

export function npmPublishTimes(repo: string): (name: string, version: string) => string | undefined {
  const times = new Map<string, Record<string, string> | undefined>();
  return (name, version) => {
    if (!times.has(name)) {
      const view = spawnSync('npm', ['view', name, 'time', '--json'], { cwd: repo, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
      times.set(name, view.status === 0 ? JSON.parse(view.stdout) as Record<string, string> : undefined);
    }
    return times.get(name)?.[version];
  };
}

const VULN_LEDGER = 'tests/vulnerabilities.json';

export interface JudgedAdvisories { due: readonly JudgedVulnerability[]; waiting: readonly JudgedVulnerability[] }

export interface CarriedRead { commit: string; at: string }

export interface VulnCheck { advisories: JudgedAdvisories; carriedFrom?: CarriedRead | undefined }

export const noNetworkOf = (error: unknown): boolean => error instanceof Error && /\bdial tcp\b/.test(error.message);

const HOUR_MS = 3_600_000;

function ago(at: string, now: Date): string {
  const hours = Math.floor((now.getTime() - Date.parse(at)) / HOUR_MS);
  if (hours < 1) return 'less than an hour ago';
  if (hours < 48) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  return `${Math.floor(hours / 24)} days ago`;
}

export const carriedLine = (carried: CarriedRead, now: Date): string =>
  `OSV could not be reached, so these are the advisories it named ${ago(carried.at, now)} (${carried.at}, on ${carried.commit.slice(0, 12)}): any published since are not here`;

export function lockfileFingerprint(repo: string): string {
  const file = join(repo, 'package-lock.json');
  return existsSync(file) ? createHash('sha256').update(readFileSync(file)).digest('hex') : '';
}

interface VulnLedger { lockfile: string; commit: string; at: string; due: readonly JudgedVulnerability[]; waiting: readonly JudgedVulnerability[] }

function readVulnerabilityLedger(repo: string): VulnLedger | undefined {
  const file = join(repo, VULN_LEDGER);
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as VulnLedger) : undefined;
}

function writeVulnerabilityLedger(repo: string, now: Date, advisories: JudgedAdvisories): void {
  const ledger: VulnLedger = { lockfile: lockfileFingerprint(repo), commit: git(repo, ['rev-parse', 'HEAD']), at: now.toISOString(), due: [...advisories.due], waiting: [...advisories.waiting] };
  const file = join(repo, VULN_LEDGER);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(ledger, null, 2)}\n`);
}

export function vulnerabilityCheck(repo: string, now: Date = new Date()): VulnCheck | { refused: string } {
  let found: Vulnerability[];
  try {
    found = vulnerabilitiesIn(repo);
  } catch (error) {
    if (!noNetworkOf(error)) throw error;
    const ledger = readVulnerabilityLedger(repo);
    if (!ledger) return { refused: 'there is no network to ask OSV about the packages, and no recorded check to carry: run ship once from a machine with internet, and it records one' };
    if (ledger.lockfile !== lockfileFingerprint(repo)) return { refused: `package-lock.json has changed since the last vulnerability check (${ledger.commit.slice(0, 12)} at ${ledger.at}), and there is no network to ask OSV about what is new: ship from a machine with internet` };
    return { advisories: { due: ledger.due, waiting: ledger.waiting }, carriedFrom: { commit: ledger.commit, at: ledger.at } };
  }
  const advisories = judgeVulnerabilities(found, npmPublishTimes(repo), now);
  writeVulnerabilityLedger(repo, now, advisories);
  return { advisories };
}

const VERIFY_RELEASE = new URL('../../scripts/root-node/verify-release.sh', import.meta.url).pathname;
export const ciTool = (repo: string, tool: string): string =>
  execFileSync('bash', [new URL('../../scripts/ci-tools.sh', import.meta.url).pathname, tool], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();

export const releaseKey = (): string => process.env.KOALA_RELEASE_KEY ?? join(homedir(), '.ssh', 'koala-release');

export const readIfThere = (file: string): string | undefined => (existsSync(file) ? readFileSync(file, 'utf8') : undefined);

export function signersAt(repo: string, release: string): string | undefined {
  const shown = spawnSync('git', ['show', `refs/tags/${release}:${RELEASE_SIGNERS}`], { cwd: repo, encoding: 'utf8' });
  return shown.status === 0 ? shown.stdout : undefined;
}

export function tagSignatureProblem(repo: string, tag: string): string | undefined {
  const checked = spawnSync('bash', [VERIFY_RELEASE, 'after', repo, tag], { encoding: 'utf8' });
  return checked.status === 0 ? undefined : checked.stderr.trim() || `verify-release.sh ended with ${checked.status}`;
}

export function signTag(repo: string, version: string, commit: string, message: string, key: string): void {
  const signed = spawnSync('git', ['-c', 'gpg.format=ssh', '-c', `user.signingkey=${key}`, 'tag', '-s', version, commit, '-m', message], { cwd: repo, stdio: 'inherit' });
  if (signed.status !== 0) throw new Error(`git could not sign ${version} with ${key}`);
}

export function githubSlug(repo: string): string {
  const origin = git(repo, ['remote', 'get-url', 'origin']);
  const slug = /github\.com[:/]([^/]+\/[^/]+?)(\.git)?$/.exec(origin)?.[1];
  if (!slug) throw new Error(`origin (${origin}) is not on GitHub`);
  return slug;
}

export function releaseWorkflowFailure(slug: string, version: string): string | undefined {
  const listed = spawnSync('gh', ['run', 'list', '--repo', slug, '--workflow', 'release.yml', '--branch', version, '--limit', '1', '--json', 'status,conclusion,url'], { encoding: 'utf8' });
  if (listed.status !== 0) return undefined;
  const [latest] = JSON.parse(listed.stdout) as { status: string; conclusion: string; url: string }[];
  return latest && latest.status === 'completed' && latest.conclusion !== 'success' ? `the Release workflow for ${version} ended ${latest.conclusion}: ${latest.url}` : undefined;
}

export function waitForRelease(slug: string, version: string, log: (line: string) => void): void {
  const started = Date.now();
  let told = 0;
  for (;;) {
    const answered = spawnSync('curl', ['-fsS', '-o', '/dev/null', `https://api.github.com/repos/${slug}/releases/tags/${version}`], { stdio: 'ignore' });
    if (answered.status === 0) return;
    const failure = releaseWorkflowFailure(slug, version);
    if (failure) throw new Error(`GitHub will not have release ${version}: ${failure}`);
    const minutes = Math.floor((Date.now() - started) / 60_000);
    if (minutes >= told + 10) {
      told = minutes;
      log(`GitHub has no release ${version} yet after ${minutes} min; the Release workflow makes it last, after the image and its attestation`);
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120_000);
  }
}

export function verifyPublished(repo: string, version: string, commit: string): string {
  const checked = spawnSync('bash', [VERIFY_RELEASE, 'image', version, commit], {
    encoding: 'utf8',
    env: { ...process.env, COSIGN: ciTool(repo, 'cosign'), PUBLISHED_IMAGE: publishedImageOf(repo), RELEASE_REPO: githubSlug(repo) },
  });
  if (checked.status !== 0) throw new Error(checked.stderr.trim() || `verify-release.sh ended with ${checked.status}`);
  return checked.stdout.trim();
}

export const changedNow = (repo: string): string[] => changedBesidesLedger(gitOut(repo, ['status', '--porcelain']));

function servingFrom(port: string): string | undefined {
  const listening = execFileSync('ss', ['-ltnpH', `sport = :${port}`], { encoding: 'utf8' });
  const pid = /pid=(\d+)/.exec(listening)?.[1];
  if (!pid) return undefined;
  try { return readlinkSync(`/proc/${pid}/cwd`); } catch { return undefined; }
}

const devStackLooks = (): DevStackLooks => ({
  rootApi: devRootApi,
  rootFrom: () => servingFrom(new URL(devRootApi).port),
  koalaFrom: devKoalaCheckout,
  koalaRevision: devKoalaRevision,
  ownerSignIn: () => (existsSync(devFile(DEV_OWNER_FILE)) ? devOwnerSignIn() : undefined),
});

export async function devStackProblem(repo: string): Promise<string | undefined> {
  return devStackProblemOf(await devStackState(repo, devStackLooks()));
}

export const DEV_STACK_LOG = 'tests/.dev-stack.log';

export function startInShipsSession(command: string, args: readonly string[], cwd: string, out: number, env: Readonly<Record<string, string>>): ChildProcess {
  return spawn(command, args, { cwd, stdio: ['ignore', out, out], env: { ...process.env, ...env } });
}

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

export async function freshDevStack(repo: string): Promise<void> {
  console.log('\n━━ a fresh dev stack: reset, set up from this checkout, then npm run dev, which asks you here before the join installs anything');
  for (const script of ['dev:reset', 'setup']) {
    console.log(`\n━━ provisioning the dev stack: npm run ${script}`);
    const done = spawnSync('npm', ['run', script], { cwd: repo, stdio: 'inherit' });
    if (done.status !== 0) throw new Error(provisioningFailed(`npm run ${script} failed (${done.status ?? done.signal})`, {}));
  }
  console.log('\n━━ provisioning the dev stack: COUPLING_LIVE=1 npm run dev, measuring what the live suites run, until root reports your Koala ready');
  const log = join(repo, DEV_STACK_LOG);
  const out = openSync(log, 'w');
  const dev = startInShipsSession('npm', ['run', 'dev'], repo, out, MEASURED_STACK);
  let stopped: string | undefined;
  dev.on('exit', (code, signal) => { stopped = `npm run dev stopped (${signal ?? code})`; });
  dev.unref();
  const shown = showGrowing(log, (text) => process.stdout.write(text));
  try {
    let told = '';
    for (;;) {
      const state = await devStackState(repo, devStackLooks());
      const devStep = devStepOf(readFileSync(log, 'utf8'));
      const said = state.kind === 'provisioning' ? state.stage : state.kind;
      if (said !== told) console.log(`  ship: ${state.kind === 'provisioning' ? state.stage : `the dev stack is ${state.kind}`}`);
      told = said;
      if (state.kind === 'ready' && devStep?.replace(/^\[\d+\] /, '').startsWith(DEV_UP_STEP)) break;
      if (stopped) throw new Error(provisioningFailed(stopped, { devStep, root: state }));
      if (state.kind === 'failed') throw new Error(provisioningFailed(state.stage, { devStep }));
      if (state.kind === 'not this checkout') throw new Error(provisioningFailed(state.why, { devStep }));
      await pause(2000);
    }
  } finally {
    shown.stop();
  }
  console.log(`\n━━ ✓ the dev stack is fresh: root reports your Koala ready, running this checkout; npm run dev runs on after ship, its output in ${DEV_STACK_LOG}`);
}

export function checkoutMoved(repo: string, commit: string): string | undefined {
  const head = git(repo, ['rev-parse', 'HEAD']);
  return head === commit ? undefined : `the checkout moved from ${commit.slice(0, 12)} to ${head.slice(0, 12)}`;
}

const LIVE_SCRIPT = resolve(import.meta.dirname, '..', 'coupling', 'live.ts');
function failuresIn(repo: string): Failures {
  const file = join(ledgerCheckout(repo), FAILURES_FILE);
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as Failures : {};
}

export function auditsOwed(repo: string, lane: 'ship' | 'soak' | 'release'): string | undefined {
  return auditHolds(lane, owedAudits(failuresIn(repo), (name) => git(repo, ['log', '-1', '--format=%cI', '--', auditFileOf(name)]).trim() || undefined));
}

export interface StepHooks {
  onPass?: (passed: StepPassed) => void;
  envFor?: (step: GateStep) => Record<string, string>;
  argsFor?: (step: GateStep) => string[] | undefined;
  onEnd?: (step: GateStep) => void;
  onFail?: (failed: StepFailed) => void;
  onRunning?: (scripts: readonly string[]) => void;
  room?: (repo: string) => void;
  logs?: string;
  stopAtFirst?: boolean;
}

export function tellingRunning(tell: (scripts: readonly string[]) => void): { begins: (scripts: readonly string[]) => void; ends: (script: string) => void } {
  let running: readonly string[] = [];
  const now = (scripts: readonly string[]): void => { running = scripts; tell(running); };
  return { begins: (scripts) => { now([...running, ...scripts]); }, ends: (script) => { now(running.filter((one) => one !== script)); } };
}

export const GATE_LOGS ='tests/.gate-logs';

export const gateLogsOf = (repo: string, lane: string): string => join(repo, GATE_LOGS, `${lane}-${new Date().toISOString().replace(/[:.]/g, '-')}`);

export const stepLogIn = (logs: string, step: GateStep): string => join(logs, `${shortName(step.script).replace(/[:/]/g, '-')}.log`);

export function runSteps(repo: string, commit: string, steps: GateStep[], env: Record<string, string>, hooks: StepHooks = {}): InOrder {
  const unmet = unmetNeeds(steps);
  if (unmet) throw new Error(unmet);
  (hooks.room ?? refuseWithoutRoom)(repo);
  const logs = hooks.logs ?? gateLogsOf(repo, 'steps');
  mkdirSync(logs, { recursive: true });
  const failuresFile = join(ledgerCheckout(repo), FAILURES_FILE);
  const failuresNow = (): Failures => (existsSync(failuresFile) ? JSON.parse(readFileSync(failuresFile, 'utf8')) as Failures : {});
  return ranInOrder(steps, (step, index) => {
    const args = hooks.argsFor?.(step) ?? ['run', step.script, '--silent'];
    const log = stepLogIn(logs, step);
    const voidedBefore = voidSaid(step, changedNow(repo), 'before');
    if (voidedBefore !== undefined) {
      const failed = { name: step.name, script: step.script, at: new Date().toISOString(), why: [voidedBefore] };
      console.log(`\n━━ ${index + 1}/${steps.length} ${step.name}\n━━ ✗ ${shortName(step.script)}: ${voidedBefore}; the run carries on`);
      hooks.onFail?.(failed);
      return { failed };
    }
    console.log(`\n━━ ${index + 1}/${steps.length} ${step.name} (npm ${args.filter((arg) => arg !== '--silent').join(' ')}); what it says is kept in ${log}`);
    const started = Date.now();
    const watch = watchQuiet({ progress: true, said: saidBeside(log) });
    const before = failuresNow();
    const out = openSync(log, 'a');
    let result;
    hooks.onRunning?.([step.script]);
    try {
      result = spawnSync('npm', args, { cwd: repo, stdio: ['inherit', out, out], env: { ...process.env, ...env, ...(hooks.envFor?.(step) ?? {}), ...timingEnv(repo, commit), [GATE_FAILURES]: failuresFile, [STOP_AT_FIRST]: hooks.stopAtFirst ? '1' : undefined, ...watch.env } });
    } finally {
      hooks.onRunning?.([]);
      watch.stop();
      closeSync(out);
    }
    hooks.onEnd?.(step);
    const minutes = minutesSince(started);
    const moved = checkoutMoved(repo, commit);
    if (moved) throw new Error(`${moved} while ${step.name} ran, so what it tested is not this commit; run it again once the checkout is back`);
    const voided = voidSaid(step, changedNow(repo), 'while');
    if (voided !== undefined) {
      const failed = { name: step.name, script: step.script, at: new Date().toISOString(), why: [voided], minutes, log };
      console.log(`━━ ✗ ${shortName(step.script)}: ${voided}; the run carries on`);
      hooks.onFail?.(failed);
      return { failed };
    }
    if (result.status !== 0) {
      const after = failuresNow();
      const failed = { name: step.name, script: step.script, at: new Date().toISOString(), why: failedDuring(before, after), files: failedFilesDuring(before, after), minutes, log };
      console.log(`━━ ✗ ${stepFailed(step, minutes)}; the run carries on`);
      for (const line of failedSaid(failed.why, readFileSync(log, 'utf8'), log)) console.log(line);
      hooks.onFail?.(failed);
      return { failed };
    }
    console.log(`━━ ✓ ${step.name} in ${minutes} min`);
    keepTimings(timingsFileOf(repo), [{ at: new Date().toISOString(), commit, kind: 'step', name: step.script, seconds: (Date.now() - started) / 1000 }]);
    const kept = { name: step.name, script: step.script, minutes, at: new Date().toISOString() };
    hooks.onPass?.(kept);
    return { passed: kept };
  }, hooks.stopAtFirst);
}

export interface RoundResult { step: GateStep; passed: boolean; minutes: number; seconds: number; log: string; notRun?: string; voided?: string }

const clock = () => new Date().toISOString().slice(11, 19);

async function runLogged(repo: string, commit: string, step: GateStep, env: Record<string, string>, logFile: string): Promise<RoundResult> {
  const started = Date.now();
  const log = createWriteStream(logFile);
  const write = (chunk: string) => { for (const line of chunk.split('\n')) if (line) log.write(`${clock()} ${urlsHidden(line)}\n`); };
  const followed = here.start({ command: 'npm', args: ['run', step.script, '--silent'], cwd: repo, env: { ...env, ...timingEnv(repo, commit), KOALA_GATE_FAILURES: join(ledgerCheckout(repo), FAILURES_FILE) } }, { heard: { stdout: write, stderr: write } });
  const untrack = runs.track(logFile, followed);
  const ran = await followed.ended.finally(() => { untrack(); });
  await new Promise<void>((done) => { log.end(done); });
  if (ran.code !== 0) appendFileSync(logFile, endedFooter(logFile, ran.code, null));
  return { step, passed: ran.code === 0, minutes: minutesSince(started), seconds: (Date.now() - started) / 1000, log: logFile };
}

const WORLD_HOLDERS: Readonly<Record<string, { file: string; variable: string; recorded: RegExp }>> = {
  [WORLD_A]: { file: 'tests/lib/world-a.ts', variable: WORLD_A_VARIABLE, recorded: WORLD_A_RECORDED },
};

const TSX = join('node_modules', 'tsx', 'dist', 'cli.mjs');

async function runInWorld(repo: string, entry: RoundEntry, env: Record<string, string>, logOf: (name: string) => string, run: (step: GateStep, given: Record<string, string>) => Promise<RoundResult>): Promise<RoundResult[]> {
  const world = entry.world!;
  const holding = WORLD_HOLDERS[world];
  if (!holding) throw new Error(`no world ${world} is known to hold; the worlds are ${Object.keys(WORLD_HOLDERS).join(', ')}`);
  const holderLog = logOf(`world-${world}`);
  const out = openSync(holderLog, 'w');
  const evidence = holderLog.replace(/\.log$/, '');
  const holder = spawn(process.execPath, [join(repo, TSX), join(repo, holding.file)], { cwd: join(repo, 'apps', 'backend'), stdio: ['pipe', out, out], env: { ...process.env, [EVIDENCE_VARIABLE]: evidence } });
  closeSync(out);
  const untrackHolder = runs.trackChild(holderLog, holder, evidence);
  const ended = new Promise<string>((done) => { holder.once('exit', (code, signal) => { done(`world ${world}'s holder ended (${signal ?? `exit ${code}`}); see ${holderLog}`); }); });
  console.log(`━━ world ${world} is built once for ${entry.steps.map((step) => shortName(step.script)).join(', ')} (${holderLog})`);
  const results: RoundResult[] = [];
  let unbuilt: string | undefined;
  let recorded: string | undefined;
  try {
    try {
      recorded = holding.recorded.exec(await untilFileSays(holderLog, holding.recorded, ended))?.[1];
    } catch (err) {
      unbuilt = (err as Error).message;
    }
    for (let next = nextInWorld(entry, results, unbuilt); next; next = nextInWorld(entry, results, unbuilt)) {
      if (next.notRun !== undefined || recorded === undefined) {
        const why = next.notRun ?? `world ${world}'s holder named no record`;
        console.log(`━━ ✗ ${next.step.name} not run: ${why}`);
        results.push({ step: next.step, passed: false, minutes: 0, seconds: 0, log: holderLog, notRun: why });
        continue;
      }
      results.push(await run(next.step, { ...env, [holding.variable]: recorded }));
    }
  } finally {
    holder.stdin?.end();
    console.log(`━━ ${await ended}`);
    untrackHolder();
  }
  return results;
}

export const VM_LOGS = 'tests/.vm-logs';

export async function ranRound(round: readonly RoundEntry[], room: (purpose: string, needsMB: number) => Promise<void>, run: (entry: RoundEntry) => Promise<RoundResult[]>): Promise<RoundResult[]> {
  try {
    await room(roundsSaid([round]), memoryOfRound(round));
  } catch (err) {
    if (!(err instanceof MemoryShortError)) throw err;
    return round.flatMap((entry) => entry.steps.map((step) => ({ step, passed: false, minutes: 0, seconds: 0, log: '', notRun: err.message })));
  }
  return (await Promise.all(round.map(run))).flat();
}

export async function runRounds(repo: string, commit: string, rounds: readonly RoundEntry[][], env: Record<string, string>, onResult: (result: RoundResult) => void = () => undefined, onRunning: (scripts: readonly string[]) => void = () => undefined): Promise<RoundResult[]> {
  const running = tellingRunning(onRunning);
  refuseWithoutRoom(repo, Math.max(1, ...rounds.map((round) => round.length)), true);
  const logs = join(repo, VM_LOGS);
  mkdirSync(logs, { recursive: true });
  const logOf = (name: string): string => join(logs, `${name.replace(/[:/]/g, '-')}-${new Date().toISOString().replace(/[:.]/g, '-')}.log`);
  const results: RoundResult[] = [];
  for (const [index, round] of rounds.entries()) {
    if (runs.stoppedBy()) break;
    console.log(`\n━━ round ${index + 1}/${rounds.length}: ${round.map((entry) => entry.steps.map((step) => step.name).join(' → ')).join(' · ')}`);
    const ran = (step: GateStep, given: Record<string, string>): Promise<RoundResult> => runLogged(repo, commit, step, given, logOf(step.script)).finally(() => { running.ends(step.script); });
    const ended = await ranRound(round, roomInMemory, (entry) => {
      running.begins(entry.steps.map((step) => step.script));
      return entry.world === undefined ? Promise.all(entry.steps.map((step) => ran(step, env))) : runInWorld(repo, entry, env, logOf, ran);
    });
    for (const result of ended) running.ends(result.step.script);
    const moved = checkoutMoved(repo, commit);
    if (moved) throw new Error(`${moved} while round ${index + 1} ran, so what it tested is not this commit; run it again once the checkout is back`);
    const finished: RoundResult[] = voidedResults(ended, changedNow(repo));
    for (const result of finished) {
      if (result.voided !== undefined) console.log(`━━ ✗ ${shortName(result.step.script)}: ${result.voided}`);
      else if (result.notRun === undefined) console.log(`━━ ${result.passed ? '✓' : '✗'} ${result.step.name} in ${result.minutes} min${result.passed ? '' : ` (${result.log})`}`);
    }
    results.push(...finished);
    keepTimings(timingsFileOf(repo), finished.filter((result) => result.passed).map((result) => ({ at: new Date().toISOString(), commit, kind: 'step' as const, name: result.step.script, seconds: result.seconds })));
    trimTimings(timingsFileOf(repo));
    for (const result of finished) onResult(result);
  }
  return results;
}

export function publishedImageOf(repo: string): string {
  const origin = git(repo, ['remote', 'get-url', 'origin']);
  const owner = /github\.com[:/]([^/]+)\//.exec(origin)?.[1];
  if (!owner) throw new Error(`origin (${origin}) is not on GitHub, so no image is published for it`);
  return `ghcr.io/${owner.toLowerCase()}/nowrinkles/app`;
}

export function updateRoot(target: string, version: string, repoDir: string): boolean {
  return spawnSync('ssh', ['-o', 'BatchMode=yes', target, 'sudo', 'bash', `${repoDir}/scripts/root-node/release-watch.sh`, version], { stdio: 'inherit', env: { ...process.env } }).status === 0;
}
