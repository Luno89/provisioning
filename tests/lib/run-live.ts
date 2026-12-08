import path from 'node:path';
import { spawn } from 'node:child_process';
import { forwardStops } from './run-live-signals.js';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { FAILURES_FILE, ledgerCheckout, withFailure, type Failures } from './audits.js';
import { changedNow, git, pushedGates } from './gate-runs.js';
import { vmSuiteRefusal } from './gates.js';
import { startWorld } from '../../packages/provision/testing/world-setup.js';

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
  writeFileSync(FAILURES, `${JSON.stringify(withFailure(failures, name, { at: new Date().toISOString(), why }), null, 1)}\n`);
}

const script = process.argv[2];
const TSX = fileURLToPath(new URL('../../node_modules/tsx/dist/cli.mjs', import.meta.url));
async function main(script: string): Promise<void> {
  const repo = fileURLToPath(new URL('../..', import.meta.url));
  const commit = git(repo, ['rev-parse', 'HEAD']);
  const refused = vmSuiteRefusal(`test:${script}`, commit, pushedGates(repo, commit), changedNow(repo));
  if (refused) {
    console.error(refused);
    process.exit(1);
  }
  const kept = process.argv.includes('--keep');
  const removeWorld = await startWorld({ containers: true, sweep: !process.argv.includes('--from-candidate') });
  const file = fileURLToPath(new URL(`../${script}.ts`, import.meta.url));
  const child = spawn(process.execPath, [TSX, file, ...process.argv.slice(3)], { stdio: 'inherit', env: process.env });
  forwardStops(process, child);
  child.on('exit', (code, signal) => {
    const passed = code === 0;
    record(script, passed);
    if (!passed) recordFailure(`tests/${script}.ts`, signal ? `stopped by ${signal}` : `exited with code ${code}`);
    const exitCode = code ?? (signal ? 1 : 0);
    (kept ? Promise.resolve() : removeWorld()).then(() => process.exit(exitCode), (err: unknown) => {
      console.error(`what this run made could not all be removed, so the next run removes it: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(exitCode || 1);
    });
  });
}

if (script && process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(script).catch((err: unknown) => {
    console.error(`the live suite ${script} could not be started: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
    process.exit(1);
  });
}
