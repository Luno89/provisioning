import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { importsOf } from './imports.js';
import { shellRuns } from './script-runs.js';
import { filesOfInputs, type BootstrapFiles } from './root-snapshot.js';

const BOOTSTRAP = 'scripts/root-node/bootstrap.sh';
const BACKEND = 'apps/backend';
const UNIT_SCRIPTS = ['start', 'start:worker'];
const FRONTEND = 'apps/frontend/';
const NPM_CI = ['package.json', 'package-lock.json'];
const WORKSPACE_MANIFEST = /^(apps|packages)\/[^/]+\/package\.json$/;
const COMPOSE_FILE = /^docker-compose\.[^/]+\.ya?ml$/;
const BIND_MOUNT = /^\s*-\s*\.\/([^:\s]+):/gm;
const IMAGE = ['Dockerfile', '.dockerignore'];
const NEVER_ON_ROOT = 'tests/';
const CODE = /\.(ts|tsx|mts|cts|js|mjs|cjs)$/;

const basenameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
const under = (path: string, folder: string): boolean => path === folder || path.startsWith(`${folder}/`);

function patternOf(glob: string): RegExp {
  let source = '';
  for (let at = 0; at < glob.length; at += 1) {
    const char = glob[at]!;
    if (char === '*' && glob[at + 1] === '*') {
      source += glob[at + 2] === '/' ? '(?:.*/)?' : '.*';
      at += glob[at + 2] === '/' ? 2 : 1;
    } else if (char === '*') source += '[^/]*';
    else if (char === '?') source += '[^/]';
    else source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${source}$`);
}

export function dockerContext(ignore: string, paths: readonly string[]): string[] {
  const rules = ignore.split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('#')).map((line) => {
    const keeps = line.startsWith('!');
    return { keeps, pattern: patternOf((keeps ? line.slice(1) : line).replace(/^\/+/, '').replace(/\/+$/, '')) };
  });
  return paths.filter((path) => {
    const parts = path.split('/');
    const prefixes = parts.map((_, at) => parts.slice(0, at + 1).join('/'));
    let kept = true;
    for (const rule of rules) if (prefixes.some((prefix) => rule.pattern.test(prefix))) kept = rule.keeps;
    return kept;
  });
}

export function bootstrapReads(tracked: readonly string[], read: (path: string) => string, importsFrom: (entry: string) => string[]): string[] {
  const reads = new Set<string>();
  const byName = new Map<string, string[]>();
  for (const path of tracked) if (!path.startsWith(NEVER_ON_ROOT)) byName.set(basenameOf(path), [...(byName.get(basenameOf(path)) ?? []), path]);
  const waiting = [BOOTSTRAP];
  const reach = (path: string): void => { if (!reads.has(path)) { reads.add(path); waiting.push(path); } };
  for (let path = waiting.pop(); path !== undefined; path = waiting.pop()) {
    reads.add(path);
    if (CODE.test(path)) for (const imported of importsFrom(path)) reads.add(imported);
    if (!path.endsWith('.sh')) continue;
    const text = read(path);
    for (const [name, paths] of byName) if (text.includes(name) && shellRuns(text, name)) paths.forEach(reach);
  }
  const unitScripts = (JSON.parse(read(`${BACKEND}/package.json`)) as { scripts?: Record<string, string> }).scripts ?? {};
  for (const script of UNIT_SCRIPTS) {
    const text = unitScripts[script];
    if (text === undefined) throw new Error(`${BACKEND}/package.json has no ${script} script, which root's units run`);
    for (const path of tracked) if (under(path, BACKEND) && shellRuns(text, path.slice(BACKEND.length + 1))) for (const imported of importsFrom(path)) reads.add(imported);
  }
  for (const path of tracked) {
    if (NPM_CI.includes(path) || WORKSPACE_MANIFEST.test(path) || path.startsWith(FRONTEND) || IMAGE.includes(path)) reads.add(path);
    if (!COMPOSE_FILE.test(path)) continue;
    reads.add(path);
    for (const [, mounted] of read(path).matchAll(BIND_MOUNT)) for (const file of tracked) if (under(file, mounted!.replace(/\/+$/, ''))) reads.add(file);
  }
  for (const path of dockerContext(read('.dockerignore'), tracked)) reads.add(path);
  return [...reads].sort();
}

export function bootstrapInputsOf(repo: string, commit: string): BootstrapFiles {
  const head = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  if (head !== commit) throw new Error(`what root's bootstrap reads is found in the checkout at ${repo}, which is at ${head.slice(0, 12)}, not ${commit.slice(0, 12)}, the commit under test`);
  const tree: Record<string, string> = {};
  for (const line of execFileSync('git', ['-C', repo, 'ls-tree', '-r', commit], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\n').filter(Boolean)) {
    const [meta, path] = line.split('\t');
    tree[path!] = meta!.split(' ')[2]!;
  }
  const reads = bootstrapReads(Object.keys(tree), (path) => readFileSync(join(repo, path), 'utf8'), (entry) => importsOf(repo, entry));
  return filesOfInputs(tree, reads);
}
