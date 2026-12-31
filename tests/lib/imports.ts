import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';

const TESTS_CONFIG = 'tests/tsconfig.json';

function compilerOptionsOf(repo: string): ts.CompilerOptions {
  const file = join(repo, TESTS_CONFIG);
  if (!existsSync(file)) throw new Error(`${TESTS_CONFIG} is not in ${repo}, so what a suite imports cannot be resolved`);
  const parsed = ts.getParsedCommandLineOfConfigFile(file, {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: (diagnostic) => { throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')); } });
  if (!parsed) throw new Error(`${TESTS_CONFIG} could not be read`);
  return parsed.options;
}

export function resolverIn(repo: string): (from: string, specifier: string) => string | undefined {
  const options = compilerOptionsOf(repo);
  const root = realpathSync(repo);
  const cache = ts.createModuleResolutionCache(root, (name) => name, options);
  return (from, specifier) => {
    const resolved = ts.resolveModuleName(specifier, join(root, from), options, ts.sys, cache).resolvedModule?.resolvedFileName;
    if (resolved === undefined || resolved.endsWith('.d.ts')) return undefined;
    const path = relative(root, realpathSync(resolved));
    return path.startsWith('..') || path.includes('node_modules/') ? undefined : path;
  };
}

function directImports(repo: string): (file: string) => string[] {
  const resolve = resolverIn(repo);
  const known = new Map<string, string[]>();
  return (file) => {
    const kept = known.get(file);
    if (kept) return kept;
    const found = ts.preProcessFile(readFileSync(join(repo, file), 'utf8'), true, true);
    const paths = found.importedFiles.flatMap((imported) => resolve(file, imported.fileName) ?? []);
    known.set(file, paths);
    return paths;
  };
}

export function importsOf(repo: string, entry: string): string[] {
  const direct = directImports(repo);
  const reached = new Set<string>();
  const waiting = [entry];
  for (let file = waiting.pop(); file !== undefined; file = waiting.pop()) {
    if (reached.has(file)) continue;
    reached.add(file);
    for (const path of direct(file)) if (!reached.has(path)) waiting.push(path);
  }
  return [...reached].sort();
}

export function referencingIn(repo: string): (literal: string) => string[] {
  const known = new Map<string, string[]>();
  return (literal) => {
    const kept = known.get(literal);
    if (kept) return kept;
    const found = spawnSync('git', ['-C', repo, 'grep', '-l', '-I', '-F', '-e', literal], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (found.status !== 0 && found.status !== 1) throw new Error(`git grep for ${literal} failed: ${found.stderr.trim()}`);
    const files = found.stdout.split('\n').filter(Boolean);
    known.set(literal, files);
    return files;
  };
}

export const readIn = (repo: string) => (file: string): string => readFileSync(join(repo, file), 'utf8');

export function importersAmong(repo: string, files: readonly string[], targets: readonly string[]): string[] {
  if (targets.length === 0) return [];
  const direct = directImports(repo);
  const importedBy = new Map<string, string[]>();
  const walked = new Set<string>();
  const waiting = [...files];
  for (let file = waiting.pop(); file !== undefined; file = waiting.pop()) {
    if (walked.has(file)) continue;
    walked.add(file);
    for (const path of direct(file)) {
      importedBy.set(path, [...(importedBy.get(path) ?? []), file]);
      if (!walked.has(path)) waiting.push(path);
    }
  }
  const reaching = new Set<string>();
  const back = [...targets];
  for (let file = back.pop(); file !== undefined; file = back.pop()) {
    if (reaching.has(file)) continue;
    reaching.add(file);
    back.push(...(importedBy.get(file) ?? []));
  }
  return files.filter((file) => reaching.has(file)).sort();
}
