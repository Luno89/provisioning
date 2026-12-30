import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { constants } from 'node:os';
import { join } from 'node:path';
import { commitLedger, readRecord, writeRecord } from './lib/gate-records.js';
import { inSoakGroup } from './lib/own-group.js';
import { here } from './lib/processes.js';
import { forwardStops } from './lib/run-live-signals.js';
import { earlyEnd, endedFromOutside, endedRecord, endingSaid, howEnded, ledgerEnded, settledResult, type GroupLook, type SoakExit } from './lib/soak-ending.js';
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

const processGroupOf = (pid: number): number => Number(readFileSync(`/proc/${pid}/stat`, 'utf8').replace(/^.*\) /s, '').split(' ')[2]);

function stopBeside(pid: number, group: number): void {
  try {
    if (processGroupOf(pid) === group) process.kill(pid, 'SIGTERM');
  } catch (err) {
    if (!['ENOENT', 'ESRCH'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err;
  }
}

async function stopWhatItRuns(unit: string, soak: number): Promise<void> {
  const { cgroup } = await lookAt(unit);
  const members = join(CGROUPS, cgroup, 'cgroup.procs');
  if (cgroup === '' || !existsSync(members)) return;
  const group = processGroupOf(process.pid);
  for (const pid of readFileSync(members, 'utf8').split('\n').filter(Boolean).map(Number)) if (pid !== soak) stopBeside(pid, group);
}

async function memoryEnded(cgroup: string): Promise<boolean> {
  const folder = join(CGROUPS, cgroup);
  const events = join(folder, 'memory.events');
  if (cgroup === '' || !existsSync(events)) return true;
  if (/^oom_kill [1-9]/m.test(readFileSync(events, 'utf8'))) return true;
  return (await here.run({ command: 'python3', args: ['-I', '-c', ENDED_BY_WATCHDOG, folder] })).code !== UNMARKED;
}

async function record(unit: string, repo: string, code: string, exit: SoakExit): Promise<void> {
  const kept = readRecord(repo, code);
  if (kept?.soaking?.unit !== unit) return;
  const { running, ...soaking } = kept.soaking;
  const pause = (): Promise<void> => new Promise((done) => { setTimeout(done, LOOK_AGAIN_MS); });
  const result = endedFromOutside(exit) ? await settledResult({ look: () => lookAt(unit), memoryEnded, pause }) : '';
  const journal = await here.run({ command: 'journalctl', args: ['--user', '-u', unit, '-o', 'cat', '--no-pager'] });
  const how = howEnded(exit, result, journal.stdout);
  const ending = { ...soaking, at: new Date().toISOString(), how, unfinished: running };
  writeRecord(repo, endedRecord(kept, ending));
  if (!earlyEnd(how)) return;
  const committed = commitLedger(repo, ledgerEnded(code, ending), RUN_LOG_FILES);
  console.error(`\n✗ soak: ${endingSaid(ending)}. It is on the commit's record${committed ? ', and the live ledger is committed on top' : ''}`);
}

const [unit, repo, code, ...command] = process.argv.slice(2);
if (unit === undefined || repo === undefined || code === undefined || command.length === 0) throw new Error('the soak starts this itself: npm run soak');
const [program, ...args] = inSoakGroup(unit, command);
const soak = spawn(program!, args, { stdio: 'inherit' });
forwardStops(process, soak);
let told: Promise<void> | undefined;
process.on('SIGTERM', () => { told ??= stopWhatItRuns(unit, soak.pid!).catch((err: Error) => { console.error(`what the soak was running could not be told to stop: ${err.message}`); }); });
const [exitCode, signal] = await once(soak, 'exit') as [number | null, NodeJS.Signals | null];
await told;
await record(unit, repo, code, { code: exitCode, signal });
process.exit(exitCode ?? 128 + constants.signals[signal!]);
