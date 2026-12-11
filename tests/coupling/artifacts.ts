import { childScopeEnv, type TestRun } from '@koala/environments';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { Ran } from './collect.js';
import { readRan } from './ran-record.js';
import { join, resolve } from 'node:path';

export const ROOT = resolve(import.meta.dirname, '..', '..');
export const OUT = join(ROOT, 'tests', '.coupling');

export type Artifact = 'in-process' | 'live';
export const ARTIFACTS: readonly Artifact[] = ['in-process', 'live'];

export interface LayerTiming { seconds: number; plainSeconds?: number; passed: boolean }

export interface Timing extends LayerTiming { layers?: Record<string, LayerTiming> }

export interface Gathered {
  artifact: Artifact;
  source: string;
  commit: string;
  at: string;
  workspaces: string[];
  complete: boolean;
  timings: Record<string, Timing>;
  files?: Record<string, string> | undefined;
}

const SOURCE_PATHS = ['apps', 'packages', 'scripts', 'charts'];

export const HASHED_PATHS = ['apps', 'packages', 'scripts', 'charts', 'tests', 'package.json', 'dependencies.pins.json'];

const git = (root: string, args: readonly string[]): string => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });

export const commitOf = (root = ROOT): string => git(root, ['rev-parse', '--short=12', 'HEAD']).trim();

export const keptAcrossGathers = (root = ROOT): string => join(resolve(root, git(root, ['rev-parse', '--git-common-dir']).trim()), 'koala-coupling');

export type SourceScope = 'all' | 'production';

const NOT_PRODUCTION = [':(exclude,glob)**/*.test.ts', ':(exclude,glob)**/*.test.tsx', ':(exclude,glob)**/*.test.mjs', ':(exclude,glob)**/testing/**'];

export function sourceOf(root = ROOT, scope: SourceScope = 'all', within: readonly string[] = SOURCE_PATHS): string {
  const hash = createHash('sha256');
  const paths = scope === 'all' ? within : [...within, ...NOT_PRODUCTION];
  hash.update(scope === 'all' ? git(root, ['rev-parse', ...within.map((path) => `HEAD:${path}`)]) : git(root, ['ls-files', '-s', '--', ...paths]));
  hash.update(git(root, ['diff', 'HEAD', '--', ...paths]));
  for (const file of git(root, ['ls-files', '--others', '--exclude-standard', '--', ...paths]).split('\n').filter(Boolean)) {
    hash.update(file).update(readFileSync(join(root, file)));
  }
  return hash.digest('hex').slice(0, 16);
}

export const SCOPE_OF: Record<Artifact, SourceScope> = { 'in-process': 'all', live: 'production' };

export const runsOf = (out: string, artifact: Artifact): string => join(out, artifact, 'runs');

export function gatherEnv(base: NodeJS.ProcessEnv, coverage: string | undefined, run: TestRun): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base, ...childScopeEnv(run) };
  delete env.COUPLING_COVERAGE;
  delete env.TEMPORAL_DEBUG;
  return coverage ? { ...env, COUPLING_COVERAGE: coverage } : env;
}
export const FAILED_NAMES = 'KOALA_FAILED_NAMES';

export function failedReport(workspace: string, named: string): string {
  const lines = named.split('\n').filter(Boolean);
  return lines.length === 0 ? `${workspace} failed with no failing test or file recorded: read its log` : `${workspace} failed in:\n${lines.map((line) => `  ${line}`).join('\n')}`;
}

export function overReport(workspace: string, named: string): string {
  return `${workspace} over budget, reported until each layer has a baseline:\n${named.split('\n').filter(Boolean).map((line) => `  ${line}`).join('\n')}`;
}

const LAYER_SCRIPT = /^npm run (test:[a-z-]+)$/;

export function layerScripts(workspace: string, test: string | undefined): string[] {
  const why = 'the gather runs each layer it names, so it must be npm run test:<layer> joined by &&';
  if (test === undefined) throw new Error(`${workspace} has no test script; ${why}`);
  const scripts = test.split('&&').map((part) => LAYER_SCRIPT.exec(part.trim())?.[1]);
  if (scripts.some((script) => script === undefined)) throw new Error(`${workspace}'s test script is "${test}"; ${why}`);
  return scripts as string[];
}

export interface LayerRun { seconds: number; passed: boolean; failed: string; over: string }

export interface WorkspaceGather { timing: Timing; failed: Record<string, string>; plainFailed: Record<string, string>; over: Record<string, string> }

const tenths = (seconds: number): number => Math.round(seconds * 10) / 10;

export async function gatherWorkspace(scripts: readonly string[], run: (script: string, covered: boolean) => Promise<LayerRun>, cost: boolean): Promise<WorkspaceGather> {
  const layers: Record<string, LayerTiming> = {};
  const failed: Record<string, string> = {};
  const plainFailed: Record<string, string> = {};
  const over: Record<string, string> = {};
  for (const script of scripts) {
    const layer = script.slice('test:'.length);
    const covered = await run(script, true);
    const plain = cost ? await run(script, false) : undefined;
    layers[layer] = { seconds: covered.seconds, ...(plain ? { plainSeconds: plain.seconds } : {}), passed: covered.passed };
    if (!covered.passed) failed[layer] = covered.failed;
    if (covered.over) over[layer] = covered.over;
    if (plain && !plain.passed) plainFailed[layer] = plain.failed;
  }
  const all = Object.values(layers);
  const seconds = tenths(all.reduce((sum, one) => sum + one.seconds, 0));
  const plainSeconds = cost ? { plainSeconds: tenths(all.reduce((sum, one) => sum + (one.plainSeconds ?? 0), 0)) } : {};
  return { timing: { seconds, ...plainSeconds, passed: all.every((one) => one.passed), layers }, failed, plainFailed, over };
}

export const layerLine = (workspace: string, layer: string, timing: LayerTiming): string =>
  `${workspace} ${layer}: ${timing.passed ? 'passed' : 'FAILED'} in ${timing.seconds}s with coverage${timing.plainSeconds === undefined ? '' : `, ${timing.plainSeconds}s without`}`;

export function gatherSummary(gathered: readonly (WorkspaceGather & { workspace: string })[]): string {
  const results = gathered.flatMap(({ workspace, timing }) => Object.entries(timing.layers ?? {}).map(([layer, one]) => layerLine(workspace, layer, one)));
  const overs = gathered.flatMap(({ workspace, over }) => Object.entries(over).map(([layer, named]) => overReport(`${workspace} ${layer}`, named)));
  const failures = gathered.flatMap(({ workspace, failed, plainFailed }) => [
    ...Object.entries(failed).map(([layer, named]) => failedReport(`${workspace} ${layer}`, named)),
    ...Object.entries(plainFailed).map(([layer, named]) => failedReport(`${workspace} ${layer} without coverage`, named)),
  ]);
  return [...results, ...overs, ...failures].join('\n');
}

const gatheredFile = (out: string, artifact: Artifact): string => join(out, artifact, 'gathered.json');

export function gatheredIn(out: string): Partial<Record<Artifact, Gathered>> {
  const found: Partial<Record<Artifact, Gathered>> = {};
  for (const artifact of ARTIFACTS) {
    const file = gatheredFile(out, artifact);
    if (existsSync(file)) found[artifact] = JSON.parse(readFileSync(file, 'utf8')) as Gathered;
  }
  return found;
}

export function record(out: string, gathered: Gathered): void {
  mkdirSync(join(out, gathered.artifact), { recursive: true });
  writeFileSync(gatheredFile(out, gathered.artifact), `${JSON.stringify(gathered, null, 1)}\n`);
}

export function judgedGather(artifact: Artifact, held: { runs: boolean; gathered: Gathered | undefined }): Gathered | undefined {
  if (held.runs && !held.gathered) throw new Error(`${artifact} holds coverage runs with no record of their gather, so that gather stopped before it finished (the code changed while it ran, or it was stopped) and its runs belong to no commit: run npm run test:integration:coupled again`);
  if (!held.runs && held.gathered) throw new Error(`${artifact} has a record of its gather from ${held.gathered.commit} but no runs: gather it again`);
  return held.gathered;
}

export interface Usable { artifacts: Set<Artifact>; problems: string[] }

export function usableIn(gathered: Partial<Record<Artifact, Gathered>>, sources: Record<SourceScope, string>): Usable {
  const artifacts = new Set<Artifact>();
  const problems: string[] = [];
  for (const artifact of ARTIFACTS) {
    const entry = gathered[artifact];
    if (!entry) continue;
    if (entry.source !== sources[SCOPE_OF[artifact]]) problems.push(`${artifact} was gathered from other code (${entry.commit}, ${entry.at}): gather it again`);
    else if (!entry.complete) problems.push(`${artifact} was gathered for ${entry.workspaces.join(', ')} only, so it judges nothing`);
    else {
      const failed = Object.entries(entry.timings).filter(([, timing]) => !timing.passed).map(([name]) => name);
      if (failed.length > 0) problems.push(`${artifact}: ${failed.join(', ')} failed while gathering, so it judges nothing`);
      else artifacts.add(artifact);
    }
  }
  return { artifacts, problems };
}

export function runsIn(dir: string): Ran[] {
  return readdirSync(dir).filter((file) => file.endsWith('.json')).map((file) => readRan(join(dir, file)));
}
