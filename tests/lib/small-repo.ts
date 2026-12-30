import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const gitIn = (repo: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: repo, encoding: 'utf8' }).trim();

export function writeIn(repo: string, file: string, text: string): void {
  mkdirSync(dirname(join(repo, file)), { recursive: true });
  writeFileSync(join(repo, file), text);
}

export function commitIn(repo: string, files: Readonly<Record<string, string>>): string {
  for (const [file, text] of Object.entries(files)) writeIn(repo, file, text);
  gitIn(repo, 'add', '-A');
  gitIn(repo, 'commit', '-qm', 'more');
  return gitIn(repo, 'rev-parse', 'HEAD');
}

export function smallRepo(place: string, files: Readonly<Record<string, string>>): { repo: string; first: string } {
  gitIn(place, 'init', '-q', '-b', 'main');
  return { repo: place, first: commitIn(place, files) };
}
