import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ledgerCheckout } from './audits.js';

describe('the ledger a run records into, found through git', () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'ledger-')));
  const main = join(home, 'repo');
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  afterAll(() => { rmSync(home, { recursive: true, force: true }); });

  it('is the main checkout from the main checkout and from a worktree of it alike', () => {
    execFileSync('git', ['init', '-q', main]);
    git(main, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'first');
    const worktree = join(home, 'elsewhere');
    git(main, 'worktree', 'add', '-q', worktree);
    expect(ledgerCheckout(main)).toBe(main);
    expect(ledgerCheckout(worktree)).toBe(main);
  });
});
