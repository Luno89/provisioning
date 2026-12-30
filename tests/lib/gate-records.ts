import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GateRecord } from './gates.js';
import { gatesDir } from './suite-contract.js';

export const gitOut = (repo: string, args: string[]): string =>
  execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

export const git = (repo: string, args: string[]): string => gitOut(repo, args).trim();

export function commitLedger(repo: string, message: string, files: readonly string[]): boolean {
  const status = git(repo, ['status', '--porcelain', '--', ...files]);
  if (!status) return false;
  git(repo, ['add', '--', ...files]);
  git(repo, ['commit', '-q', '-m', message, '--', ...files]);
  return true;
}

export function readRecord(repo: string, commit: string, dir = gatesDir(repo)): GateRecord | undefined {
  const file = join(dir, `${commit}.json`);
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as GateRecord) : undefined;
}

export function writeRecord(repo: string, record: GateRecord): void {
  mkdirSync(gatesDir(repo), { recursive: true });
  writeFileSync(join(gatesDir(repo), `${record.commit}.json`), `${JSON.stringify(record, null, 2)}\n`);
}
