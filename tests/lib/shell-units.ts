import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

export const repoRoot = (): string => resolve(import.meta.dirname, '..', '..');

export interface BatsTools { bats: string; support: string; assert: string }

const TOOLS = { bats: 'bats-core', support: 'bats-support', assert: 'bats-assert' } as const;

interface Pins { components: { name: string; version: string; fetch?: string; ciTool?: boolean }[] }

export function batsTools(root: string, pins: Pins, folder: string, fetched: (path: string) => boolean): BatsTools | { missing: string } {
  const paths: Partial<Record<keyof BatsTools, string>> = {};
  for (const [role, name] of Object.entries(TOOLS) as [keyof BatsTools, string][]) {
    const pinned = pins.components.find((component) => component.ciTool && component.name === name);
    if (!pinned) return { missing: `${name} is not pinned in dependencies.pins.json as a test tool, so the scripts' unit tests cannot run` };
    const { version, fetch: kind } = pinned;
    const inside = /^(tree|library):(.+)$/.exec(kind ?? '')?.[2];
    if (!inside) return { missing: `${name} is pinned to be fetched as ${kind}, which unpacks no folder to run it from` };
    const path = join(folder, `${name}-${version}`, inside);
    if (!fetched(join(folder, `.${name}-${version}`)) || !fetched(path)) return { missing: `${name} ${version} is not fetched into ${relative(root, folder)}: npm run test:unit fetches it, or bash scripts/ci-tools.sh ${name}, at its pinned checksum` };
    paths[role] = path;
  }
  return paths as BatsTools;
}

export function repoBatsTools(root = repoRoot()): BatsTools | { missing: string } {
  const pins = JSON.parse(readFileSync(join(root, 'dependencies.pins.json'), 'utf8')) as Pins;
  return batsTools(root, pins, process.env['CI_TOOLS'] ?? join(root, '.ci-tools'), existsSync);
}

export const runsBats = (bats: string) => (program: string, args: readonly unknown[]): boolean => program === 'bash' && args[0] === bats;

export function batsFiles(root: string, folder = 'scripts'): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.bats') && /(^|\/)tests$/.test(dir)) found.push(path);
    }
  };
  walk(folder);
  return found.sort();
}

export interface BatsResult { name: string; ok: boolean; skipped: boolean; said: string }

export function batsResults(tap: string): BatsResult[] {
  const results: BatsResult[] = [];
  for (const line of tap.split('\n')) {
    const found = /^(ok|not ok) \d+ (.*?)(?: # skip(?: (.*))?)?$/.exec(line);
    if (found) {
      results.push({ name: found[2]!, ok: found[1] === 'ok', skipped: line.includes(' # skip'), said: found[3] ?? '' });
      continue;
    }
    const last = results.at(-1);
    if (last && line.startsWith('# ')) last.said += `${line.slice(2)}\n`;
  }
  return results;
}

export interface BatsRun { results: BatsResult[]; code: number | null; stderr: string }

export function runBats(tools: BatsTools, file: string, env: NodeJS.ProcessEnv): BatsRun {
  const ran = spawnSync('bash', [tools.bats, '--tap', file], { encoding: 'utf8', env: { ...env, KOALA_BATS_SUPPORT: tools.support, KOALA_BATS_ASSERT: tools.assert } });
  return { results: batsResults(ran.stdout), code: ran.status, stderr: `${ran.stderr}${ran.error ? String(ran.error) : ''}` };
}
