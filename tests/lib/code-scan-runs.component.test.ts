import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { exportCommit, rulesAt } from './code-scan-runs.js';

const folders: string[] = [];
const folder = (): string => {
  const made = mkdtempSync(join(tmpdir(), 'code-scan-'));
  folders.push(made);
  return made;
};
afterEach(() => { for (const made of folders.splice(0)) rmSync(made, { recursive: true, force: true }); });

const git = (repo: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: repo, encoding: 'utf8' }).trim();

function write(root: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}

function repoWith(files: Record<string, string>): string {
  const repo = folder();
  git(repo, 'init', '-q');
  write(repo, files);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'one');
  return repo;
}

describe('what a scan is given to read', () => {
  it('is the commit as it was made, and nothing of the checkout beside it', async () => {
    const repo = repoWith({ 'src/a.ts': 'committed' });
    write(repo, { 'src/a.ts': 'changed since', 'apps/backend/data/key': 'a secret', 'apps/backend/.env': 'TOKEN=a-secret' });
    const tree = folder();
    await exportCommit(repo, 'HEAD', tree);
    expect(readdirSync(tree, { recursive: true }).map(String).sort()).toEqual(['src', 'src/a.ts']);
    expect(readFileSync(join(tree, 'src/a.ts'), 'utf8')).toBe('committed');
  });

  it('never holds an environment file, even one that was committed, but does hold the example of one', async () => {
    const repo = repoWith({ '.env': 'A=1', 'apps/backend/.env': 'TOKEN=a', 'apps/backend/.env.local': 'TOKEN=b', 'apps/backend/.env.example': 'TOKEN=', 'src/a.ts': 'x' });
    const tree = folder();
    await exportCommit(repo, 'HEAD', tree);
    expect(readdirSync(tree, { recursive: true }).map(String).filter((path) => path.includes('.env'))).toEqual(['apps/backend/.env.example']);
    expect(existsSync(join(tree, 'src/a.ts'))).toBe(true);
  });

  it('refuses a commit that is not there', async () => {
    await expect(exportCommit(repoWith({ a: 'x' }), 'no-such-commit', folder())).rejects.toThrow('no-such-commit');
  });
});

describe('the rules as they were fetched', () => {
  it('are every folder and what each rule in the chosen ones says, a rule\'s own test files left alone', () => {
    const rules = folder();
    write(rules, {
      'html/security/a.yaml': 'rules:\n- id: a\n  message: about a\n',
      'html/security/deeper/b.yml': 'rules:\n- id: b\n  message: about b\n',
      'html/security/a.test.yaml': 'kind: Pod\n',
      'html/security/a.html': '<p>',
      'html/best-practice/c.yaml': 'rules:\n- id: c\n  message: about c\n',
    });
    const read = rulesAt(rules, (all) => all.filter((one) => one === 'html/security'));
    expect(read.folders).toEqual(['html/security']);
    expect([...read.messages]).toEqual([['a', 'about a'], ['b', 'about b']]);
  });
});
