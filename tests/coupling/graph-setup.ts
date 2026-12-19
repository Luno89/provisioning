import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';
import { succeeded } from '@koala/engine-core/processes';
import { here } from '../lib/processes.js';
import { ROOT } from './artifacts.js';
import { LAYER_GRAPHS, type HeldGraphs, type LayerGraph } from './repo-graph.js';
import type {} from './layer-graph.js';
import { DISK_TESTS, runDiskFolderOf } from '@koala/environments';
import { namedSetup } from '@koala/environments/testing';

const GRAPH_CLI = join(ROOT, 'tests', 'coupling', 'graph-cli.ts');
const TSX = join(ROOT, 'node_modules', '.bin', 'tsx');

export default namedSetup('the repo graphs', async (project: TestProject): Promise<() => void> => {
  const folder = runDiskFolderOf(process.env, DISK_TESTS, `repo-graphs-${process.pid}`, 'a layer\'s repo graphs are held');
  mkdirSync(folder, { recursive: true });
  const names = Object.keys(LAYER_GRAPHS) as LayerGraph[];
  const held: HeldGraphs = Object.fromEntries(names.map((name) => [name, join(folder, `${name}.json`)]));
  const said = await Promise.all(names.map((name) => succeeded(here, { command: TSX, args: [GRAPH_CLI, name, held[name]!], cwd: ROOT })));
  process.stderr.write(said.join(''));
  project.provide('repoGraphs', held);
  return () => { rmSync(folder, { recursive: true, force: true }); };
});
