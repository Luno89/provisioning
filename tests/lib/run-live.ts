import path from 'node:path';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { runKept } from './kept-run.js';
import { STOPS } from './suite-contract.js';
import { EVIDENCE_VARIABLE, exitCodeOf, keepRunningVms, markFailing, outcomeOf, outcomeText, secretsOf } from './failure-evidence.js';
import { DISK_TESTS, vmFolderOf } from '@koala/environments';
import { fileURLToPath } from 'node:url';
import { FAILURES_FILE, ledgerCheckout, withFailure, type Failures } from './audits.js';
import { changedNow, git, pushedGates } from './gate-runs.js';
import { lowerFailures, suiteMeasuring, vmSuiteRefusal } from './gates.js';
import { startWorld } from '@koala/environments/testing';
import { afterMeasuredSuite, beforeMeasuredSuite } from '../coupling/live.js';
import { holdLiveRun } from '../tiers/live-hold.js';
import { failedRunEntries, stepFailuresIn } from './live-steps.js';
import { firstCauseIn } from './run-summary.js';
import { urlsHidden } from './shown-url.js';

type Record = { passed?: string; failed?: string };
type Ledger = { [script: string]: Record };

const LEDGER_HOME = ledgerCheckout(fileURLToPath(new URL('../..', import.meta.url)));
const LEDGER = path.join(LEDGER_HOME, 'tests', 'last-passed.json');
const TABLE = path.join(LEDGER_HOME, 'tests', 'LAST-PASSED.md');

const readLedger = (): Ledger => {
  try {
    return JSON.parse(readFileSync(LEDGER, 'utf8')) as Ledger;
  } catch {
    return {};
  }
};

const day = (at: string | undefined): string => (at ? at.slice(0, 16).replace('T', ' ') : '—');

export function tableOf(ledger: Ledger): string {
  const rows = Object.entries(ledger).sort(([a], [b]) => a.localeCompare(b));
  return [
    '# When each live and integration script last passed',
    '',
    'Written by `tests/lib/run-live.ts`, which every `npm run test:*-live` and `test:*-integration` script goes through. Times are UTC.',
    '',
    '| Script | Last passed | Last failed |',
    '|---|---|---|',
    ...rows.map(([script, record]) => `| \`${script}\` | ${day(record.passed)} | ${day(record.failed)} |`),
    '',
  ].join('\n');
}

export function recorded(ledger: Ledger, script: string, passed: boolean, at: string): Ledger {
  const current = ledger[script] ?? {};
  return { ...ledger, [script]: passed ? { ...current, passed: at } : { ...current, failed: at } };
}

function record(script: string, passed: boolean): void {
  const ledger = recorded(readLedger(), script, passed, new Date().toISOString());
  writeFileSync(LEDGER, `${JSON.stringify(ledger, null, 2)}\n`);
  writeFileSync(TABLE, tableOf(ledger));
}

const FAILURES = path.join(LEDGER_HOME, FAILURES_FILE);

function recordFailure(name: string, why: string): void {
  const failures = existsSync(FAILURES) ? JSON.parse(readFileSync(FAILURES, 'utf8')) as Failures : {};
  writeFileSync(FAILURES, `${JSON.stringify(withFailure(failures, name, { at: new Date().toISOString(), why: urlsHidden(why) }), null, 1)}\n`);
}

const script = process.argv[2];
const TSX = fileURLToPath(new URL('../../node_modules/tsx/dist/cli.mjs', import.meta.url));
async function main(script: string): Promise<void> {
  const repo = fileURLToPath(new URL('../..', import.meta.url));
  const commit = git(repo, ['rev-parse', 'HEAD']);
  const gates = pushedGates(repo, commit);
  const refused = vmSuiteRefusal(`test:${script}`, commit, gates, changedNow(repo));
  if (refused) {
    console.error(refused);
    process.exit(1);
  }
  const lowerFailed = lowerFailures(`test:${script}`, commit, gates);
  if (lowerFailed) console.log(lowerFailed);
  const letMainMove = await holdLiveRun(process.env);
  const kept = process.argv.includes('--keep');
  const measuring = suiteMeasuring(`test:${script}`, process.env);
  const measured = 'devStack' in measuring;
  if ('unmeasured' in measuring) console.log(measuring.unmeasured);
  if (measured) await beforeMeasuredSuite();
  const removeWorld = await startWorld({ containers: true, sweep: !process.argv.includes('--from-candidate') });
  const file = fileURLToPath(new URL(`../${script}.ts`, import.meta.url));
  const folder = path.join(repo, 'tests', '.vm-logs', `${script}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  mkdirSync(folder, { recursive: true });
  const { COUPLING_LIVE: _measuring, ...unmeasuredEnv } = process.env;
  const suiteEnv = { ...(measured ? process.env : unmeasuredEnv), [EVIDENCE_VARIABLE]: folder };
  for (const stop of STOPS) process.on(stop, () => { markFailing(suiteEnv); });
  const ended = await runKept({ command: process.execPath, args: [TSX, file, ...process.argv.slice(3)], log: path.join(folder, 'run.log'), env: suiteEnv, wrapper: process, secrets: secretsOf(process.env) });
  const outcome = outcomeOf(ended, ended.lastLines);
  const passed = outcome.outcome === 'passed';
  record(script, passed);
  if (measured) console.log(await afterMeasuredSuite(`tests/${script}.ts`, passed));
  writeFileSync(path.join(folder, 'outcome.txt'), outcomeText(outcome));
  if (passed) {
    for (const entry of readdirSync(folder, { withFileTypes: true })) if (entry.isDirectory()) rmSync(path.join(folder, entry.name), { recursive: true, force: true });
  } else {
    await keepRunningVms(vmFolderOf(process.env, DISK_TESTS), folder, undefined, secretsOf(process.env)).catch((err: unknown) => { console.error(`what the VMs still running said could not all be kept: ${err instanceof Error ? err.message : String(err)}`); });
    for (const entry of failedRunEntries(script, folder, outcome, stepFailuresIn(folder), firstCauseIn(readFileSync(path.join(folder, 'run.log'), 'utf8')))) recordFailure(entry.name, entry.why);
    console.error(`this run is ${outcome.outcome}; what it said and each VM's serial log, journal and pod events are kept in ${folder}`);
  }
  const exitCode = exitCodeOf(outcome, ended.code);
  try {
    if (!kept) await removeWorld();
    await letMainMove();
    process.exit(exitCode);
  } catch (err) {
    console.error(`what this run made could not all be removed, so the next run removes it: ${err instanceof Error ? err.message : String(err)}`);
    await letMainMove();
    process.exit(exitCode || 1);
  }
}

if (script && process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(script).catch((err: unknown) => {
    console.error(`the live suite ${script} could not be started: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
    process.exit(1);
  });
}
