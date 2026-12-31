import { spawnSync } from 'node:child_process';
import { isAbsolute, join, relative } from 'node:path';
import { SETUPS_WANTED } from '../tiers/projects.js';

export interface Configured { config: string; workspace: string; project: string; names: string[] }

type Named = string | readonly unknown[] | undefined;
interface Under { runner?: string; reporters?: Named; globalSetup?: Named; setupFiles?: Named; environment?: string }
export interface VitestTest extends Under { projects?: ReadonlyArray<{ test?: Under & { name?: string } }> }

export const configOf = (workspace: string): string => `${workspace}/vitest.config.ts`;

const listed = (value: Named): unknown[] => (value === undefined ? [] : typeof value === 'string' ? [value] : [...value]);

function namedIn(under: Under): string[] {
  const all = [under.runner, under.environment, ...listed(under.reporters), ...listed(under.globalSetup), ...listed(under.setupFiles)];
  return all.map((one) => (Array.isArray(one) ? (one as unknown[])[0] : one)).filter((one): one is string => typeof one === 'string' && (isAbsolute(one) || one.startsWith('.')));
}

export function configuredBy(root: string, workspace: string, test: VitestTest): Configured[] {
  const config = configOf(workspace);
  const projects = test.projects ?? [];
  if (projects.length === 0) throw new Error(`${config} names no projects, so the plan cannot say which test files run under what it names`);
  const inherited = namedIn(test);
  return projects.map(({ test: own }) => {
    if (!own?.name) throw new Error(`${config} has a project with no name, so the plan cannot say which test files run under what it names`);
    const names = [...inherited, ...namedIn(own)].map((name) => relative(root, isAbsolute(name) ? name : join(root, workspace, name)));
    return { config, workspace, project: own.name, names: [...new Set(names)].sort() };
  });
}

export function configuredIn(root: string): Configured[] {
  const env = { ...process.env };
  delete env[SETUPS_WANTED];
  const said = spawnSync(join(root, 'node_modules', '.bin', 'tsx'), [join(root, 'tests', 'coupling', 'test-configs-cli.ts')], { cwd: root, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (said.status !== 0) throw new Error(`the vitest configs could not be read, so what runs under them is not known: ${said.stderr.trim() || said.error?.message}`);
  return JSON.parse(said.stdout) as Configured[];
}
