import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { rehearsedRootFrom, type RehearsedRoot } from './release-lab.js';
import { gatesDir } from './suite-contract.js';

const REHEARSED_ROOT = 'rehearsed-root.json';

export function readRehearsedRoot(repo: string): RehearsedRoot | undefined {
  const file = join(gatesDir(repo), REHEARSED_ROOT);
  return rehearsedRootFrom(existsSync(file) ? readFileSync(file, 'utf8') : undefined);
}

export function recordRehearsedRoot(repo: string, commit: string, at: Date): void {
  mkdirSync(gatesDir(repo), { recursive: true });
  writeFileSync(join(gatesDir(repo), REHEARSED_ROOT), `${JSON.stringify({ commit, at: at.toISOString() } satisfies RehearsedRoot, null, 2)}\n`);
}
