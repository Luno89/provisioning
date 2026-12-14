import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';

export const STOPS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

export const WORLD_A_VARIABLE = 'KOALA_WORLD_A';

export const gatesDir = (repo: string): string =>
  join(resolve(repo, execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()), 'koala-gates');
