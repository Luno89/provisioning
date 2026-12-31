import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { constants } from 'node:os';
import { join } from 'node:path';
import { commitLedger, readRecord, writeRecord } from './lib/gate-records.js';
import { soakStartOf } from './lib/own-group.js';
import { here } from './lib/processes.js';
import { forwardStops } from './lib/run-live-signals.js';
import { besideIn, earlyEnd, endedFromOutside, endedRecord, endingSaid, howEnded, ledgerEnded, settledResult, type GroupLook, type RunningProcess, type SoakExit } from './lib/soak-ending.js';
import { RUN_LOG_FILES } from './lib/step-names.js';

const CGROUPS = '/sys/fs/cgroup';
const ENDED_BY_WATCHDOG = 'import os, sys; sys.exit(0 if "user.oomd_ooms" in os.listxattr(sys.argv[1]) else 3)';
const UNMARKED = 3;
const LOOK_AGAIN_MS = 200;

async function lookAt(unit: string): Promise<GroupLook> {
  const shown = await here.run({ command: 'systemctl', args: ['--user', 'show', unit, '-p', 'ActiveState', '-p', 'Result', '-p', 'ControlGroup'] });
  if (shown.code !== 0) throw new Error(`systemd could not say how ${unit} ended: ${shown.stderr.trim()}`);
  const value = (name: string): string => new RegExp(`^${name}=(.*)$`, 'm').exec(shown.stdout)?.[1] ?? '';
  return { active: ['active', 'deactivating'].includes(value('ActiveState')), result: value('Result'), cgroup: value('ControlGroup') };
}

function unlessGone<T>(act: () => T): T | undefined {
  try {
    return act();
  } catch (err) {
    if (['ENOENT', 'ESRCH'].includes((err as NodeJS.ErrnoException).code ?? '')) return undefined;
    throw err;
  }
}

function processNow(pid: number): RunningProcess | undefined {
  const stat = unlessGone(() => readFileSync(`/proc/${pid}/stat`, 'utf8'));
  if (stat === undefined) return undefined;
  const [, parent, group] = stat.replace(/^.*\) /s, '').split(' ');
  return { pid, parent: Number(parent), group: Number(group) };
}

function stopWhatItRuns(soak: number): void {
  const running = readdirSync('/proc').filter((name) => /^\d+$/.test(name)).flatMap((name) => processNow(Number(name)) ?? []);
  for (const pid of besideIn(running, soak)) unlessGone(() => process.kill(pid, 'SIGTERM'));
}

async function memoryEnded(cgroup: string): Promise<boolean> {
  const folder = join(CGROUPS, cgroup);
  const events = join(folder, 'memory.events');
  if (cgroup === '' || !existsSync(events)) return true;
  if (/^oom_kill [1-9]/m.test(readFileSync(events, 'utf8'))) return true;
  return (await here.run({ command: 'python3', args: ['-I', '-c', ENDED_BY_WATCHDOG, folder] })).code !== UNMARKED;
}

async function systemdOf(unit: string): Promise<{ result: string; journal: string }> {
  const pause = (): Promise<void> => new Promise((done) => { setTimeout(done, LOOK_AGAIN_MS); });
  const result = await settledResult({ look: () => lookAt(unit), memoryEnded, pause });
  const journal = await here.run({ command: 'journalctl', args: ['--user', '-u', unit, '-o', 'cat', '--no-pager'] });
  return { result, journal: journal.stdout };
}

async function record(unit: string, repo: string, code: string, exit: SoakExit): Promise<void> {
  const kept = readRecord(repo, code);
  if (kept?.soaking?.unit !== unit) return;
  const { running, ...soaking } = kept.soaking;
  const { result, journal } = endedFromOutside(exit) && soaking.ungrouped === undefined ? await systemdOf(unit) : { result: '', journal: '' };
  const how = howEnded(exit, result, journal);
  const ending = { ...soaking, at: new Date().toISOString(), how, unfinished: running };
  writeRecord(repo, endedRecord(kept, ending));
  if (!earlyEnd(how)) return;
  const committed = commitLedger(repo, ledgerEnded(code, ending), RUN_LOG_FILES);
  console.error(`\n✗ soak: ${endingSaid(ending)}. It is on the commit's record${committed ? ', and the live ledger is committed on top' : ''}`);
}

const [unit, repo, code, ungrouped, ...asked] = process.argv.slice(2);
if (unit === undefined || repo === undefined || code === undefined || ungrouped === undefined || asked.length === 0) throw new Error('the soak starts this itself: npm run soak');
const { command: [program, ...args], env } = soakStartOf(unit, ungrouped, asked);
const soak = spawn(program!, args, { stdio: 'inherit', env });
process.on('SIGTERM', () => { stopWhatItRuns(soak.pid!); });
forwardStops(process, soak);
const [exitCode, signal] = await once(soak, 'exit') as [number | null, NodeJS.Signals | null];
await record(unit, repo, code, { code: exitCode, signal });
process.exit(exitCode ?? 128 + constants.signals[signal!]);
