import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readOverSsh, type SshTarget } from '../../apps/backend/src/infrastructure/services/ssh-session.js';

export const EVIDENCE_VARIABLE = 'KOALA_EVIDENCE_DIR';
export const VM_FOLDER_PREFIX = 'disposable-vm-';
export const VM_FACTS_FILE = 'vm.json';

export type ReadFromVm = (target: SshTarget, command: string) => Promise<string>;

const JOURNAL = 'sudo journalctl --no-pager -n 4000';
const POD_EVENTS = 'sudo k3s kubectl get events -A --sort-by=.lastTimestamp';

const said = (err: unknown): string => `could not be collected: ${err instanceof Error ? err.message : String(err)}\n`;

async function readOrSay(read: ReadFromVm, target: SshTarget | undefined, command: string, why: string): Promise<string> {
  if (!target) return `could not be collected: ${why}\n`;
  try {
    return await read(target, command);
  } catch (err) {
    return said(err);
  }
}

export async function keepVmEvidence(workDir: string, folder: string, read: ReadFromVm = readOverSsh): Promise<void> {
  const kept = join(folder, workDir.split('/').filter(Boolean).pop()!);
  mkdirSync(kept, { recursive: true });
  const serial = join(workDir, 'serial.log');
  if (existsSync(serial)) copyFileSync(serial, join(kept, 'serial.log'));
  else writeFileSync(join(kept, 'serial.log'), 'could not be collected: the VM wrote no serial log\n');
  const factsFile = join(workDir, VM_FACTS_FILE);
  const keyFile = join(workDir, 'id_ed25519');
  const facts = existsSync(factsFile) && existsSync(keyFile)
    ? JSON.parse(readFileSync(factsFile, 'utf8')) as { port: number; username: string }
    : undefined;
  const target: SshTarget | undefined = facts ? { host: '127.0.0.1', port: facts.port, user: facts.username, privateKey: readFileSync(keyFile, 'utf8') } : undefined;
  const why = 'the VM left no address or key to ask it';
  writeFileSync(join(kept, 'journal.log'), await readOrSay(read, target, JOURNAL, why));
  writeFileSync(join(kept, 'pod-events.log'), await readOrSay(read, target, POD_EVENTS, why));
}

export async function keepRunningVms(vms: string, folder: string, read: ReadFromVm = readOverSsh): Promise<void> {
  if (!existsSync(vms)) return;
  for (const entry of readdirSync(vms, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name.startsWith(VM_FOLDER_PREFIX)) await keepVmEvidence(join(vms, entry.name), folder, read);
  }
}

export interface RunEnd { code: number | null; signal: NodeJS.Signals | null; stoppedBy?: NodeJS.Signals | undefined }
export interface RunOutcome { outcome: 'passed' | 'failed' | 'stopped'; why: string; lastLines: string[] }

export function lastLines(text: string, count = 40): string[] {
  return text.split('\n').filter((line) => line.trim()).slice(-count);
}

export function outcomeOf(end: RunEnd, last: string[]): RunOutcome {
  if (end.stoppedBy) return { outcome: 'stopped', why: `stopped by ${end.stoppedBy}`, lastLines: last };
  if (end.signal) return { outcome: 'stopped', why: `stopped by ${end.signal}`, lastLines: last };
  if (end.code === 0) return { outcome: 'passed', why: 'exited with code 0', lastLines: last };
  return { outcome: 'failed', why: `exited with code ${end.code}`, lastLines: last };
}

export const outcomeText = (outcome: RunOutcome): string => `${outcome.outcome}: ${outcome.why}\nlast lines:\n${outcome.lastLines.join('\n')}\n`;

export async function keepWhenAsked(workDir: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const folder = env[EVIDENCE_VARIABLE];
  if (folder) await keepVmEvidence(workDir, folder);
}
