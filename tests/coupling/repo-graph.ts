import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SetupFailed } from '@koala/provision/testing/setup-failed';
import { sourceOf } from './artifacts.js';
import { assemble, buildParts, hashText, isTest, type Graph, type GraphOptions, type ProjectPart } from './graph.js';
import { MATCHES, outsideEnds, projectsOf, WORKSPACES, workspaceOf, type Workspace } from './workspaces.js';

type Detail = { withinFiles?: boolean; handOffs?: boolean; fromTests?: boolean };

export const graphKey = (root: string, workspaces: readonly Workspace[], detail: Detail): string => createHash('sha256')
  .update(sourceOf(root, 'all', ['apps', 'packages', 'scripts', 'charts', 'tests']))
  .update(JSON.stringify({ workspaces: workspaces.map((workspace) => workspace.name), withinFiles: detail.withinFiles ?? false, handOffs: detail.handOffs ?? false, ...(detail.fromTests ? { fromTests: true } : {}) }))
  .digest('hex')
  .slice(0, 24);

export const graphsIn = (root: string): string => join(root, 'tests', '.coupling', 'graphs');

const TOOL = join(import.meta.dirname);
const KEPT_GRAPHS = 4;

export const partsKey = (root: string, workspaces: readonly Workspace[], detail: Detail): string => {
  const hash = createHash('sha256');
  for (const file of readdirSync(TOOL).filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts')).sort()) hash.update(file).update(readFileSync(join(TOOL, file)));
  hash.update(readFileSync(join(root, 'package-lock.json')));
  for (const workspace of workspaces) hash.update(readFileSync(join(root, workspace.folder, workspace.tsconfig)));
  hash.update(JSON.stringify({ workspaces: workspaces.map((workspace) => workspace.name), withinFiles: detail.withinFiles ?? false, handOffs: detail.handOffs ?? false, ...(detail.fromTests ? { fromTests: true } : {}) }));
  return hash.digest('hex').slice(0, 24);
};

const writeWhole = (file: string, value: unknown): void => {
  const writing = `${file}.${process.pid}`;
  writeFileSync(writing, JSON.stringify(value));
  renameSync(writing, file);
};

export const keepNewest = (folder: string, matching: RegExp, count: number, listed: (folder: string) => string[] = readdirSync): void => {
  const found = listed(folder).filter((name) => matching.test(name)).flatMap((name) => {
    const stat = statSync(join(folder, name), { throwIfNoEntry: false });
    return stat ? [{ name, at: stat.mtimeMs }] : [];
  }).sort((a, b) => b.at - a.at);
  for (const old of found.slice(count)) rmSync(join(folder, old.name), { force: true });
};

export interface Built { graph: Graph; file: string; reused?: { workspaces: number; of: number } }

export const builtGraph = (root: string, workspaces: readonly Workspace[] = WORKSPACES, detail: Detail = {}): Built => {
  const folder = graphsIn(root);
  const kept = join(folder, `${graphKey(root, workspaces, detail)}.json`);
  if (existsSync(kept)) return { graph: JSON.parse(readFileSync(kept, 'utf8')) as Graph, file: kept };
  mkdirSync(folder, { recursive: true });
  const { fromTests, ...within } = detail;
  const options: GraphOptions = { projects: projectsOf(root, workspaces), root, matches: MATCHES, extraEnds: outsideEnds(root), calledFrom: (file) => (fromTests === true || !isTest(file)) && workspaceOf(file) !== undefined, dependencies: true, ...within };
  const partsFile = join(folder, `parts-${partsKey(root, workspaces, detail)}.json`);
  const cached = existsSync(partsFile) ? JSON.parse(readFileSync(partsFile, 'utf8')) as ProjectPart[] : undefined;
  const hashes = new Map<string, string | undefined>();
  const hashOf = (file: string): string | undefined => {
    if (!hashes.has(file)) hashes.set(file, existsSync(join(root, file)) ? hashText(readFileSync(join(root, file), 'utf8')) : undefined);
    return hashes.get(file);
  };
  const { parts, reused } = buildParts(options, cached ? { hashOf, parts: cached } : undefined);
  const graph = assemble(options, parts);
  writeWhole(kept, graph);
  writeWhole(partsFile, parts);
  keepNewest(folder, /^[0-9a-f]{24}\.json$/, KEPT_GRAPHS);
  keepNewest(folder, /^parts-[0-9a-f]{24}\.json$/, KEPT_GRAPHS);
  return { graph, file: kept, ...(cached ? { reused: { workspaces: reused, of: parts.length } } : {}) };
};

export const repoGraph = (root: string, workspaces: readonly Workspace[] = WORKSPACES, detail: Detail = {}): Graph => builtGraph(root, workspaces, detail).graph;

export interface LayerGraphSpec { workspaces: readonly string[]; detail: Detail }

export const LAYER_GRAPHS = {
  ends: { workspaces: ['backend', 'frontend', 'local-agent'], detail: {} },
  flows: { workspaces: WORKSPACES.map((workspace) => workspace.name), detail: { withinFiles: true } },
  trace: { workspaces: WORKSPACES.map((workspace) => workspace.name), detail: { withinFiles: true, handOffs: true } },
} as const satisfies Record<string, LayerGraphSpec>;

export type LayerGraph = keyof typeof LAYER_GRAPHS;

export const isLayerGraph = (name: string): name is LayerGraph => name in LAYER_GRAPHS;

export const workspacesNamed = (names: readonly string[]): Workspace[] => WORKSPACES.filter((workspace) => names.includes(workspace.name));

export const NO_LAYER_GRAPH = (name: string): string => `the repository's ${name} graph was not built for this run: the layer's repo-graphs setup (tests/coupling/graph-setup.ts) builds each graph LAYER_GRAPHS names once, before its tests, so no test waits on a build`;

export type HeldGraphs = Partial<Record<LayerGraph, string>>;

export const HELD_GRAPH_GONE = (name: string, file: string): string => `the repository's ${name} graph its layer's repo-graphs setup held for this run, ${file}, is gone: the setup removes it only at its teardown`;

export function layerGraphOf(name: LayerGraph, held: HeldGraphs | undefined): Graph {
  const file = held?.[name];
  if (!file) throw new SetupFailed(NO_LAYER_GRAPH(name));
  if (!existsSync(file)) throw new SetupFailed(HELD_GRAPH_GONE(name, file));
  return JSON.parse(readFileSync(file, 'utf8')) as Graph;
}
