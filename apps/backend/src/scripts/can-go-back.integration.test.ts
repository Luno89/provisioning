import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { nodeProcesses } from '@koala/engine-core/node-processes';
import { testDatabase, testDatabaseAt } from '../platform/lib/test-database.js';
import { testKeyEnv } from '../platform/testing/keys.js';
import { ONE_WAY_CHANGES_FILE, whyNotBackTo } from './can-go-back.js';

const CHECKOUT = join(import.meta.dirname, '..', '..', '..', '..');
const REFUSED = '2 accounts have no current email, since someone else took the address each of them had. A release from before that could happen keeps one account per email, the empty one included, so it cannot start on these';

const account = (id: string, email: string) => ({ id, email, twoFactorEnabled: false, emailVerified: true, createdAt: '2026-10-01T00:00:00.000Z' });

function rootsRepository(): string {
  const repo = mkdtempSync(join(tmpdir(), 'can-go-back-'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo, encoding: 'utf8', stdio: 'pipe' });
  execFileSync('git', ['init', '-q', repo]);
  writeFileSync(join(repo, 'README'), 'before any one-way change was named\n');
  git('add', '.');
  git('commit', '-q', '-m', 'before');
  git('tag', 'v2026.12.18');
  mkdirSync(dirname(join(repo, ONE_WAY_CHANGES_FILE)), { recursive: true });
  writeFileSync(join(repo, ONE_WAY_CHANGES_FILE), '["accounts-without-an-email"]\n');
  git('add', '.');
  git('commit', '-q', '-m', 'accounts may have no email');
  git('tag', 'v2026.12.29');
  return repo;
}

describe('asking this release, in root\'s real repository and Mongo, whether another release can run root\'s data', () => {
  it('refuses the release whose tree carries no list once two accounts have no email, and lets the one that names the change through', async () => {
    const repo = rootsRepository();
    const db = await testDatabase();
    await db.accounts.saveUser(account('ann', ''));
    await db.accounts.saveUser(account('bo', ''));
    const open = async () => ({ accounts: db.accounts, close: async () => undefined });
    expect(await whyNotBackTo('v2026.12.18', repo, open)).toEqual([REFUSED]);
    expect(await whyNotBackTo('v2026.12.29', repo, open)).toEqual([]);
    await expect(whyNotBackTo('v2020.01.01', repo, open)).rejects.toThrow(/Not a valid object name v2020\.01\.01/);
  });
});

describe('can-go-back.ts run as update.sh runs it', () => {
  const firstCommit = () => execFileSync('git', ['rev-list', '--max-parents=0', 'HEAD'], { cwd: CHECKOUT, encoding: 'utf8' }).trim().split('\n')[0]!;
  const asked = (uri: string, ...args: string[]) => nodeProcesses.run({
    command: join(CHECKOUT, 'node_modules', '.bin', 'tsx'),
    args: [join(import.meta.dirname, 'can-go-back.ts'), ...args],
    cwd: CHECKOUT,
    env: { PATH: process.env.PATH ?? '', ...testKeyEnv('can-go-back'), MONGO_URI: uri },
  });

  it('ends with the code that means refused and the reason alone on its output, for a release from before the change when two accounts have no email', async () => {
    const { db, uri } = await testDatabaseAt();
    await db.accounts.saveUser(account('ann', ''));
    await db.accounts.saveUser(account('bo', ''));
    const ran = await asked(uri, firstCommit());
    expect({ code: ran.code, stdout: ran.stdout }).toEqual({ code: 3, stdout: `${REFUSED}\n` });
  });

  it('ends well and says nothing, for that release while one account has no email', async () => {
    const { db, uri } = await testDatabaseAt();
    await db.accounts.saveUser(account('ann', ''));
    await db.accounts.saveUser(account('bo', 'bo@example.com'));
    const ran = await asked(uri, firstCommit());
    expect({ code: ran.code, stdout: ran.stdout }).toEqual({ code: 0, stdout: '' });
  });

  it('ends as a failed step, never as a refusal, when root\'s Mongo cannot be reached or no release is named', async () => {
    const unreachable = await asked('mongodb://127.0.0.1:1/koala?serverSelectionTimeoutMS=500', firstCommit());
    expect(unreachable.code).toBe(1);
    expect(unreachable.stdout).toBe('');
    expect(unreachable.stderr).toContain('[can-go-back] failed:');
    const unnamed = await asked('mongodb://127.0.0.1:1/koala?serverSelectionTimeoutMS=500');
    expect(unnamed.code).toBe(1);
    expect(unnamed.stderr).toContain('can-go-back.ts takes the one release root would move to, and was given none');
  });
});
