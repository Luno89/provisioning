import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Processes, ProcessRun } from '@koala/engine-core/processes';
import { memoryDatabase } from '../platform/testing/memory-database.js';
import { testKeyEnv } from '../platform/testing/keys.js';
import { answered, ask, CANNOT_GO_BACK, ONE_WAY_CHANGES_FILE, oneWayChanges, releaseAsked, rootsData, whyNotBackTo } from './can-go-back.js';

const REPO = resolve(import.meta.dirname, '../../../..');

const account = (id: string, email: string) => ({ id, email, twoFactorEnabled: false, emailVerified: true, createdAt: '2026-10-01T00:00:00.000Z' });

async function rootWith(...emails: string[]) {
  const { accounts } = memoryDatabase();
  for (const [at, email] of emails.entries()) await accounts.saveUser(account(`person-${at}`, email));
  const opened = { times: 0, closed: 0 };
  return {
    opened,
    open: async () => {
      opened.times += 1;
      return { accounts, close: async () => { opened.closed += 1; } };
    },
  };
}

function checkoutNaming(names: string[]): string {
  const repo = mkdtempSync(join(tmpdir(), 'can-go-back-'));
  mkdirSync(dirname(join(repo, ONE_WAY_CHANGES_FILE)), { recursive: true });
  writeFileSync(join(repo, ONE_WAY_CHANGES_FILE), JSON.stringify(names));
  return repo;
}

function gitWhere(lists: Record<string, string | undefined>): Processes & { runs: ProcessRun[] } {
  const runs: ProcessRun[] = [];
  return {
    runs,
    run: async (run) => {
      runs.push(run);
      const [verb, ...rest] = run.args;
      if (verb === 'ls-tree') {
        const ref = rest[1]!;
        if (!(ref in lists)) return { code: 128, stdout: '', stderr: `fatal: Not a valid object name ${ref}` };
        return { code: 0, stdout: lists[ref] === undefined ? '' : `${ONE_WAY_CHANGES_FILE}\n`, stderr: '' };
      }
      if (verb === 'show') return { code: 0, stdout: lists[rest[0]!.split(':')[0]!]!, stderr: '' };
      return { code: 1, stdout: '', stderr: `unexpected git ${run.args.join(' ')}` };
    },
  };
}

describe('the changes this release names as ones an earlier release cannot run', () => {
  it('are each in the list it carries for a later release to read, so it is never refused its own data', async () => {
    const carried = JSON.parse(readFileSync(join(REPO, ONE_WAY_CHANGES_FILE), 'utf8')) as string[];
    expect(oneWayChanges(await (await rootWith()).open()).map((change) => change.name)).toEqual(carried);
    expect(carried).toEqual(['accounts-without-an-email']);
  });
});

describe('asking the release root runs whether another can run its data', () => {
  it('lets root go back to a release from before accounts could lose their email while at most one has none', async () => {
    const repo = checkoutNaming(['accounts-without-an-email']);
    for (const emails of [['ann@example.com', 'bo@example.com'], ['', 'bo@example.com']]) {
      const root = await rootWith(...emails);
      expect(await whyNotBackTo('v2026.12.18', repo, root.open, gitWhere({ 'v2026.12.18': undefined }))).toEqual([]);
      expect(root.opened).toEqual({ times: 1, closed: 1 });
    }
  });

  it('refuses a release from before accounts could lose their email once two have none, saying why', async () => {
    const root = await rootWith('', '', 'cy@example.com');
    const git = gitWhere({ 'v2026.12.18': undefined });
    const repo = checkoutNaming(['accounts-without-an-email']);
    expect(await whyNotBackTo('v2026.12.18', repo, root.open, git)).toEqual([
      '2 accounts have no current email, since someone else took the address each of them had. A release from before that could happen keeps one account per email, the empty one included, so it cannot start on these',
    ]);
    expect(root.opened).toEqual({ times: 1, closed: 1 });
    expect(git.runs).toEqual([{ command: 'git', args: ['ls-tree', '--name-only', 'v2026.12.18', '--', ONE_WAY_CHANGES_FILE], cwd: repo }]);
  });

  it('lets root move to a release that understands accounts without an email, whatever root holds, without reading Mongo', async () => {
    const root = await rootWith('', '', '');
    const git = gitWhere({ 'v2027.01.05': '["accounts-without-an-email", "something-later"]' });
    expect(await whyNotBackTo('v2027.01.05', checkoutNaming(['accounts-without-an-email']), root.open, git)).toEqual([]);
    expect(root.opened).toEqual({ times: 0, closed: 0 });
    expect(git.runs.map((run) => run.args.slice(0, 2).join(' '))).toEqual(['ls-tree --name-only', 'show v2027.01.05:apps/backend/src/platform/one-way-changes.json']);
  });

  it('fails, rather than guess, for a release this root\'s repository does not have', async () => {
    const root = await rootWith('', '');
    await expect(whyNotBackTo('v2020.01.01', checkoutNaming(['accounts-without-an-email']), root.open, gitWhere({}))).rejects.toThrow('fatal: Not a valid object name v2020.01.01');
    expect(root.opened.times).toBe(0);
  });

  it('closes the database it read even when reading it failed', async () => {
    const opened = { closed: 0 };
    const { accounts } = memoryDatabase();
    accounts.getUsers = async () => { throw new Error('connection closed'); };
    const open = async () => ({ accounts, close: async () => { opened.closed += 1; } });
    await expect(whyNotBackTo('v2026.12.18', checkoutNaming(['accounts-without-an-email']), open, gitWhere({ 'v2026.12.18': undefined }))).rejects.toThrow('connection closed');
    expect(opened.closed).toBe(1);
  });
});

describe('root\'s data, as the check opens it', () => {
  it('is the database root\'s own settings name, connected before anything reads it', async () => {
    const steps: string[] = [];
    const { accounts } = memoryDatabase();
    const open = rootsData({ ...testKeyEnv('can-go-back'), MONGO_URI: 'mongodb://127.0.0.1:27017/koala-root' }, (settings) => {
      steps.push(`made for ${settings.mongo.dbName}`);
      return { accounts, init: async () => { steps.push('connected'); }, close: async () => { steps.push('closed'); } };
    });
    expect(steps).toEqual([]);
    const db = await open();
    expect(steps).toEqual(['made for koala-root', 'connected']);
    expect(db.accounts).toBe(accounts);
  });

  it('is refused, saying which setting is missing, when root\'s settings name no Mongo, and nothing is connected', async () => {
    const made: string[] = [];
    const open = rootsData(testKeyEnv('can-go-back'), () => { made.push('made'); throw new Error('never reached'); });
    await expect(open()).rejects.toThrow(/MONGO_URI/);
    expect(made).toEqual([]);
  });
});

describe('what update.sh hears back', () => {
  const heard = () => {
    const lines: string[] = [];
    return { lines, out: { write: (text: string) => { lines.push(text); return true; } }, program: {} as { exitCode?: number } };
  };

  it('is nothing and success when root may go back', async () => {
    const said = heard();
    await answered(Promise.resolve([]), said.out, said.program);
    expect(said.lines).toEqual([]);
    expect(said.program.exitCode).toBeUndefined();
  });

  it('is each reason on its own line and the code that means refused, never the one a failed check ends with', async () => {
    const said = heard();
    await answered(Promise.resolve(['2 accounts have no current email', 'every run is dated']), said.out, said.program);
    expect(said.lines).toEqual(['2 accounts have no current email\nevery run is dated\n']);
    expect(said.program.exitCode).toBe(CANNOT_GO_BACK);
    expect(CANNOT_GO_BACK).toBe(3);
  });

  it('is the refusal for the release named on the command line, from root\'s own data', async () => {
    const said = heard();
    const root = await rootWith('', '');
    await ask(['v2026.12.18'], checkoutNaming(['accounts-without-an-email']), root.open, said.out, said.program, gitWhere({ 'v2026.12.18': undefined }));
    expect(said.lines).toEqual(['2 accounts have no current email, since someone else took the address each of them had. A release from before that could happen keeps one account per email, the empty one included, so it cannot start on these\n']);
    expect(said.program.exitCode).toBe(CANNOT_GO_BACK);
    expect(root.opened).toEqual({ times: 1, closed: 1 });
  });

  it('is a failure, with nothing said and root\'s data never opened, when no release is named', async () => {
    const said = heard();
    const root = await rootWith('', '');
    await expect(ask([], checkoutNaming(['accounts-without-an-email']), root.open, said.out, said.program, gitWhere({}))).rejects.toThrow('can-go-back.ts takes the one release root would move to, and was given none');
    expect(said.lines).toEqual([]);
    expect(said.program.exitCode).toBeUndefined();
    expect(root.opened.times).toBe(0);
  });

  it('names the one release it is asked about, and refuses to be asked about none or several', () => {
    expect(releaseAsked(['v2026.12.18'])).toBe('v2026.12.18');
    expect(() => releaseAsked([])).toThrow('can-go-back.ts takes the one release root would move to, and was given none');
    expect(() => releaseAsked(['v2026.12.18', 'v2026.12.11'])).toThrow('can-go-back.ts takes the one release root would move to, and was given v2026.12.18 v2026.12.11');
  });
});
