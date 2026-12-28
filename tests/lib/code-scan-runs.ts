import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { withScratch } from '@koala/engine-core/files';
import { succeeded } from '@koala/engine-core/processes';
import { renderChart } from '../coupling/chart-trace.js';
import { chartFiles, chosenRules, judgeScan, readReviewed, readScan, REVIEWED_FILE, ruleMessages, scanCommand, scanSaid } from './code-scan.js';
import { ciTool } from './gate-runs.js';
import { pinnedImage } from './pinned-image.js';
import { here } from './processes.js';

const ENVIRONMENT_FILE = /(^|\/)\.env(\.(?!example$)[^/]*)?$/;
const RULE_FILE = /(?<!\.test)\.ya?ml$/;
const CHART = 'charts/instance';
const RENDERED = 'charts/instance/rendered';
const CHART_NEEDS = ['publicUrl=https://koala.example.com', 'storage.total=1Gi'];

export async function exportCommit(repo: string, commit: string, into: string): Promise<void> {
  const files = await succeeded(here, { command: 'git', args: ['ls-tree', '-r', '-z', '--name-only', commit], cwd: repo });
  const without = files.split('\0').filter((file) => ENVIRONMENT_FILE.test(file)).map((file) => `:(top,exclude,literal)${file}`);
  await withScratch('code-scan-archive', async (folder) => {
    const archive = join(folder, 'commit.tar');
    await succeeded(here, { command: 'git', args: ['archive', '--format=tar', `--output=${archive}`, commit, '--', ':(top)', ...without], cwd: repo });
    await succeeded(here, { command: 'tar', args: ['-xf', archive, '-C', into] });
  });
}

export function rulesAt(rules: string, choose: (folders: readonly string[]) => string[] = chosenRules): { folders: string[]; messages: Map<string, string> } {
  const all = readdirSync(rules, { recursive: true, withFileTypes: true });
  const pathOf = (entry: (typeof all)[number]): string => join(entry.parentPath, entry.name).slice(rules.length + 1);
  const folders = choose(all.filter((entry) => entry.isDirectory()).map(pathOf));
  const files = all.filter((entry) => entry.isFile() && RULE_FILE.test(entry.name)).map(pathOf).filter((file) => folders.some((folder) => file.startsWith(`${folder}/`)));
  return { folders, messages: ruleMessages(files.sort().map((file) => readFileSync(join(rules, file), 'utf8'))) };
}

function renderInto(tree: string): void {
  const rendered = renderChart('koala', join(tree, CHART), CHART_NEEDS.flatMap((value) => ['--set', value]));
  mkdirSync(join(tree, RENDERED));
  for (const [template, content] of chartFiles(rendered)) writeFileSync(join(tree, RENDERED, template), content);
}

export async function scanCode(repo: string, commit: string): Promise<string[]> {
  return withScratch('code-scan', async (tree) => {
    await exportCommit(repo, commit, tree);
    renderInto(tree);
    const rules = ciTool(repo, 'semgrep-rules');
    const { folders, messages } = rulesAt(rules);
    const output = await succeeded(here, scanCommand({ image: pinnedImage('semgrep/semgrep'), tree, rules, folders, user: `${process.getuid!()}:${process.getgid!()}` }));
    const read = readScan(output, (file) => readFileSync(join(tree, file), 'utf8'), messages);
    return scanSaid(judgeScan(read.findings, readReviewed(readFileSync(join(tree, REVIEWED_FILE), 'utf8'))), read);
  });
}
