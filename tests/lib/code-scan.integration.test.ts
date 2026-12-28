import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { scanCode } from './code-scan-runs.js';

const CHART = resolve(import.meta.dirname, '..', '..', 'charts', 'instance');
const HANDLER = "const child = require('child_process');\n\nfunction handler(req, res) {\n  child.exec('ls ' + req.query.folder);\n  res.end();\n}\nmodule.exports = handler;\n";

const repos: string[] = [];
afterEach(() => { for (const repo of repos.splice(0)) rmSync(repo, { recursive: true, force: true }); });

function commit(repo: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) writeFileSync(join(repo, path), content);
  execFileSync('git', ['add', '-A'], { cwd: repo });
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'one'], { cwd: repo });
}

function repoWithAFault(): string {
  const repo = mkdtempSync(join(tmpdir(), 'scanned-'));
  repos.push(repo);
  execFileSync('git', ['init', '-q'], { cwd: repo });
  mkdirSync(join(repo, 'charts'));
  mkdirSync(join(repo, 'src'));
  cpSync(CHART, join(repo, 'charts', 'instance'), { recursive: true });
  commit(repo, { 'src/handler.js': HANDLER, 'semgrep.toml': '', '.env': `AWS_ACCESS_KEY_ID=${['AKIA', 'QWERTYUIOPASDFGH'].join('')}\n` });
  return repo;
}

describe('scanning a commit with the pinned Semgrep and its pinned rules', () => {
  it('says the fault in the code and the ones in the rendered chart, reads no environment file, and says no more of a finding once it is judged', async () => {
    const repo = repoWithAFault();
    const said = await scanCode(repo, 'HEAD');
    const fault = said.find((line) => line.startsWith('detect-child-process  src/handler.js:'));
    expect(fault).toBeDefined();
    expect(said.some((line) => line.includes('charts/instance/rendered/app.yaml'))).toBe(true);
    expect(said.join('\n')).not.toMatch(/\.env|AKIA/);

    const code = /\(code ([0-9a-f]{16})\)/.exec(fault!)![1]!;
    commit(repo, { 'semgrep.toml': `[[Reviewed]]\nrule = "detect-child-process"\nfile = "src/handler.js"\ncode = "${code}"\nreason = "a test's own handler"\n` });
    const again = await scanCode(repo, 'HEAD');
    expect(again.some((line) => line.startsWith('detect-child-process'))).toBe(false);
    expect(again.find((line) => line.includes(' to judge, '))).toContain(', 1 judged safe in semgrep.toml');
  });
});
