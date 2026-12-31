import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FAILURES_FILE, ledgerCheckout, type Failures } from './audits.js';
import { git, readRecord } from './gate-records.js';
import { openFailures, owedFailures, ownTestsOf, ranLong, unrun, type Owed } from './owed.js';
import { codeNow, passedDir, passedOn } from './passed-on.js';
import { gatesDir } from './suite-contract.js';

export interface Standing { branch: string; open: Owed[]; owed: Owed[] }

export interface SmallChecks { branch: string; failed: Owed[]; changed: string[]; since: string | undefined }

export const branchOf = (repo: string): string => git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']);

export function failuresOf(repo: string): Failures {
  const file = join(ledgerCheckout(repo), FAILURES_FILE);
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as Failures : {};
}

function inHead(repo: string, commit: string): boolean {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', commit, 'HEAD'], { cwd: repo, stdio: 'ignore' });
    return true;
  } catch (err) {
    if ((err as { status?: number }).status === 1) return false;
    throw err;
  }
}

const passedHere = (repo: string): Map<string, string> => passedOn(passedDir(repo), codeNow(repo));

const open = (repo: string, branch: string): Owed[] =>
  openFailures(failuresOf(repo), { branch, holds: (commit) => inHead(repo, commit), exists: (file) => existsSync(join(repo, file)) });

export function standingIn(repo: string): Standing {
  const branch = branchOf(repo);
  const standing = open(repo, branch);
  return { branch, open: standing, owed: standing.length === 0 ? [] : owedFailures(standing, passedHere(repo)) };
}

export function changedSinceLongRun(repo: string): { since: string | undefined; files: string[] } {
  const records = gatesDir(repo);
  const since = git(repo, ['rev-list', 'HEAD']).split('\n').find((commit) => ranLong(readRecord(repo, commit, records)));
  if (since === undefined) return { since, files: [] };
  return { since, files: git(repo, ['diff', '--name-only', '--no-renames', since]).split('\n').filter(Boolean) };
}

export function smallChecksOwed(repo: string): SmallChecks {
  const branch = branchOf(repo);
  const passed = passedHere(repo);
  const { since, files } = changedSinceLongRun(repo);
  return {
    branch,
    failed: owedFailures(open(repo, branch), passed),
    changed: unrun(ownTestsOf(files,(file) => existsSync(join(repo, file))), passed),
    since,
  };
}
