import { childScopeEnv, type TestRun } from '@koala/environments/run';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { slowerFirst } from '../lib/timings.js';
import type { Ran } from './collect.js';
import { readRan } from './ran-record.js';
import { COLLECTION, COLLECTION_OFF, RUN_TAG } from './staged.js';
import { join, resolve } from 'node:path';

export const ROOT = resolve(import.meta.dirname, '..', '..');
export const OUT = join(ROOT, 'tests', '.coupling');

export interface LayerTiming { seconds: number; plainSeconds?: number; passed: boolean }

export interface Timing extends LayerTiming { layers?: Record<string, LayerTiming> }

const SOURCE_PATHS = ['apps', 'packages', 'scripts', 'charts'];

export const HASHED_PATHS = ['apps', 'packages', 'scripts', 'charts', 'tests', 'package.json', 'dependencies.pins.json'];

const git = (root: string, args: readonly string[]): string => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });

export const commitOf = (root = ROOT): string => git(root, ['rev-parse', '--short=12', 'HEAD']).trim();

export const keptAcrossGathers = (root = ROOT): string => join(resolve(root, git(root, ['rev-parse', '--git-common-dir']).trim()), 'koala-coupling');

export const proofStore = (root = ROOT): string => join(keptAcrossGathers(root), 'proofs');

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


export function gatherEnv(base: NodeJS.ProcessEnv, coverage: string | undefined, run: TestRun): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base, ...childScopeEnv(run) };
  delete env[RUN_TAG];
  delete env.TEMPORAL_DEBUG;
  return { ...env, [COLLECTION]: coverage ?? COLLECTION_OFF };
}
export const FAILED_NAMES = 'KOALA_FAILED_NAMES';

export interface LayerFailed { named: string; log: string }

export function failedReport(workspace: string, failed: LayerFailed): string {
  const lines = failed.named.split('\n').filter(Boolean);
  return lines.length === 0
    ? `${workspace} failed with no failing test or file recorded: read its log, ${failed.log}`
    : `${workspace} failed in:\n${[...lines, `its whole output: ${failed.log}`].map((line) => `  ${line}`).join('\n')}`;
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

export interface LayerRun { seconds: number; passed: boolean; failed: string; over: string; log: string }

export interface WorkspaceGather { timing: Timing; failed: Record<string, LayerFailed>; plainFailed: Record<string, LayerFailed>; over: Record<string, string> }

const tenths = (seconds: number): number => Math.round(seconds * 10) / 10;

export async function gatherWorkspace(scripts: readonly string[], run: (script: string, covered: boolean) => Promise<LayerRun>, cost: boolean, stopAtFirst = false): Promise<WorkspaceGather> {
  const layers: Record<string, LayerTiming> = {};
  const failed: Record<string, LayerFailed> = {};
  const plainFailed: Record<string, LayerFailed> = {};
  const over: Record<string, string> = {};
  for (const script of scripts) {
    const layer = script.slice('test:'.length);
    const covered = await run(script, true);
    const plain = cost ? await run(script, false) : undefined;
    layers[layer] = { seconds: covered.seconds, ...(plain ? { plainSeconds: plain.seconds } : {}), passed: covered.passed };
    if (!covered.passed) failed[layer] = { named: covered.failed, log: covered.log };
    if (covered.over) over[layer] = covered.over;
    if (plain && !plain.passed) plainFailed[layer] = { named: plain.failed, log: plain.log };
    if (stopAtFirst && !covered.passed) break;
  }
  const all = Object.values(layers);
  const seconds = tenths(all.reduce((sum, one) => sum + one.seconds, 0));
  const plainSeconds = cost ? { plainSeconds: tenths(all.reduce((sum, one) => sum + (one.plainSeconds ?? 0), 0)) } : {};
  return { timing: { seconds, ...plainSeconds, passed: all.every((one) => one.passed), layers }, failed, plainFailed, over };
}

export const layerLine = (workspace: string, layer: string, timing: LayerTiming): string =>
  `${workspace} ${layer}: ${timing.passed ? 'passed' : 'FAILED'} in ${timing.seconds}s with coverage${timing.plainSeconds === undefined ? '' : `, ${timing.plainSeconds}s without`}`;

export function gatherSummary(gathered: readonly (WorkspaceGather & { workspace: string })[], slow: readonly string[] = []): string {
  const results = gathered.flatMap(({ workspace, timing }) => Object.entries(timing.layers ?? {}).map(([layer, one]) => layerLine(workspace, layer, one)));
  const overs = gathered.flatMap(({ workspace, over }) => Object.entries(over).map(([layer, named]) => overReport(`${workspace} ${layer}`, named)));
  const failures = gathered.flatMap(({ workspace, failed, plainFailed }) => [
    ...Object.entries(failed).map(([layer, one]) => failedReport(`${workspace} ${layer}`, one)),
    ...Object.entries(plainFailed).map(([layer, one]) => failedReport(`${workspace} ${layer} without coverage`, one)),
  ]);
  return [...slowerFirst(slow), ...results, ...overs, ...failures].join('\n');
}

export function runsIn(dir: string): Ran[] {
  return readdirSync(dir).filter((file) => file.endsWith('.json')).map((file) => readRan(join(dir, file)));
}
