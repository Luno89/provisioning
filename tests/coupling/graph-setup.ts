import { join } from 'node:path';
import type { TestProject } from 'vitest/node';
import { succeeded } from '@koala/engine-core/processes';
import { here } from '../lib/processes.js';
import { ROOT } from './artifacts.js';
import { LAYER_GRAPHS } from './repo-graph.js';
import type {} from './layer-graph.js';
import { namedSetup } from '@koala/environments/testing';

const GRAPH_CLI = join(ROOT, 'tests', 'coupling', 'graph-cli.ts');
const TSX = join(ROOT, 'node_modules', '.bin', 'tsx');

export default namedSetup('the repo graphs', async (project: TestProject): Promise<void> => {
  const names = Object.keys(LAYER_GRAPHS);
  const said = await Promise.all(names.map((name) => succeeded(here, { command: TSX, args: [GRAPH_CLI, name], cwd: ROOT })));
  process.stderr.write(said.join(''));
  project.provide('repoGraphs', names);
});
