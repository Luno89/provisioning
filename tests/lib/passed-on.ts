import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { blobHash } from '../coupling/staged.js';
import { LEDGER_FILES } from './gates.js';
import { gatesDir } from './suite-contract.js';

export const PASSED_ON = 'KOALA_PASSED_ON';
export const PASSED_OFF = 'off';
export const KEPT_CODES = 100;

const git = (repo: string, args: readonly string[]): string => execFileSync('git', [...args], { cwd: repo, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

const EXECUTABLE = 0o100;

function heldAt(path: string): string | undefined {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return undefined;
  if (stat.isDirectory()) return 'a repository of its own';
  if (stat.isSymbolicLink()) return `120000 ${blobHash(readlinkSync(path))}`;
  return `${stat.mode & EXECUTABLE ? '100755' : '100644'} ${blobHash(readFileSync(path))}`;
}

export function codeNow(repo: string): string {
  const held = new Map<string, string>();
  for (const line of git(repo, ['ls-tree', '-r', '-z', 'HEAD']).split('\0').filter(Boolean)) {
    const [meta, path] = line.split('\t') as [string, string];
    const [mode, , blob] = meta.split(' ');
    held.set(path, `${mode} ${blob}`);
  }
  for (const line of git(repo, ['status', '--porcelain=v1', '-z', '-uall', '--no-renames']).split('\0').filter(Boolean)) {
    const path = line.slice(3);
    const now = heldAt(join(repo, path));
    if (now === undefined) held.delete(path);
    else held.set(path, now);
  }
  for (const ledger of LEDGER_FILES) held.delete(ledger);
  const hash = createHash('sha256');
  for (const path of [...held.keys()].sort()) hash.update(`${held.get(path)}\t${path}\0`);
  return hash.digest('hex').slice(0, 32);
}

export const passedDir = (repo: string): string => join(gatesDir(repo), 'passed');

const fileOf = (dir: string, code: string): string => join(dir, `${code}.jsonl`);

interface PassedRow { file: string; at: string }

export function keepPassed(dir: string, code: string, files: readonly string[], at: string): void {
  if (files.length === 0) return;
  mkdirSync(dir, { recursive: true });
  appendFileSync(fileOf(dir, code), files.map((file) => `${JSON.stringify({ file, at } satisfies PassedRow)}\n`).join(''));
  const kept = readdirSync(dir).filter((name) => name !== `${code}.jsonl`);
  if (kept.length < KEPT_CODES) return;
  const oldestFirst = kept.map((name) => ({ name, at: statSync(join(dir, name), { throwIfNoEntry: false })?.mtimeMs ?? 0 })).sort((a, b) => a.at - b.at);
  for (const { name } of oldestFirst.slice(0, kept.length - KEPT_CODES + 1)) rmSync(join(dir, name), { force: true });
}

export function passedOn(dir: string, code: string): Map<string, string> {
  const file = fileOf(dir, code);
  const passed = new Map<string, string>();
  if (!existsSync(file)) return passed;
  for (const line of readFileSync(file, 'utf8').split('\n').filter(Boolean)) {
    const row = JSON.parse(line) as PassedRow;
    if (row.at > (passed.get(row.file) ?? '')) passed.set(row.file, row.at);
  }
  return passed;
}
