import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { redacted } from '../../apps/backend/src/infrastructure/lib/server-orders.js';
import { readOverSsh, type SshTarget } from '../../apps/backend/src/infrastructure/services/ssh-session.js';

export const EVIDENCE_VARIABLE = 'KOALA_EVIDENCE_DIR';
export const FAILING_MARKER = 'failing';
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

const SECRET_NAME = /KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL/i;

export function secretsOf(env: NodeJS.ProcessEnv, ...texts: string[]): string[] {
  const named = Object.entries(env).filter(([name, value]) => SECRET_NAME.test(name) && value).map(([, value]) => value!);
  return [...named, ...texts.flatMap((text) => text.split('\n'))];
}

const clean = (text: string, secrets: readonly string[]): string => text.split('\n').map((line) => redacted(line, secrets)).join('\n');

export async function keepVmEvidence(workDir: string, folder: string, read: ReadFromVm = readOverSsh, secrets: readonly string[] = secretsOf(process.env)): Promise<void> {
  const kept = join(folder, workDir.split('/').filter(Boolean).pop()!);
  mkdirSync(kept, { recursive: true });
  const keyFile = join(workDir, 'id_ed25519');
  const key = existsSync(keyFile) ? readFileSync(keyFile, 'utf8') : '';
  const hidden = [...secrets, ...key.split('\n')];
  const serial = join(workDir, 'serial.log');
  writeFileSync(join(kept, 'serial.log'), existsSync(serial) ? clean(readFileSync(serial, 'utf8'), hidden) : 'could not be collected: the VM wrote no serial log\n');
  const factsFile = join(workDir, VM_FACTS_FILE);
  const facts = existsSync(factsFile) && key ? JSON.parse(readFileSync(factsFile, 'utf8')) as { port: number; username: string } : undefined;
  const target: SshTarget | undefined = facts ? { host: '127.0.0.1', port: facts.port, user: facts.username, privateKey: key } : undefined;
  const why = 'the VM left no address or key to ask it';
  writeFileSync(join(kept, 'journal.log'), clean(await readOrSay(read, target, JOURNAL, why), hidden));
  writeFileSync(join(kept, 'pod-events.log'), clean(await readOrSay(read, target, POD_EVENTS, why), hidden));
}

export async function keepRunningVms(vms: string, folder: string, read: ReadFromVm = readOverSsh, secrets?: readonly string[]): Promise<void> {
  if (!existsSync(vms)) return;
  for (const entry of readdirSync(vms, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name.startsWith(VM_FOLDER_PREFIX)) await keepVmEvidence(join(vms, entry.name), folder, read, secrets);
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

export function markFailing(env: NodeJS.ProcessEnv = process.env): void {
  const folder = env[EVIDENCE_VARIABLE];
  if (!folder) return;
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, FAILING_MARKER), '');
}

export async function keepThen(workDir: string, release: () => Promise<void>, env: NodeJS.ProcessEnv = process.env, read: ReadFromVm = readOverSsh): Promise<void> {
  const folder = env[EVIDENCE_VARIABLE];
  try {
    if (folder && existsSync(join(folder, FAILING_MARKER))) await keepVmEvidence(workDir, folder, read, secretsOf(env));
  } catch (err) {
    try {
      writeFileSync(join(folder!, 'evidence-error.txt'), `the evidence of ${workDir} could not be kept: ${err instanceof Error ? err.message : String(err)}\n`);
    } catch {
      console.error(`the evidence of ${workDir} could not be kept, nor why written: ${err instanceof Error ? err.message : String(err)}`);
    }
  } finally {
    await release();
  }
}

export const exitCodeOf = (outcome: RunOutcome, code: number | null = 0): number => (outcome.outcome === 'passed' ? 0 : code || 1);
