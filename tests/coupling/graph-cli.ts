import { linkSync } from 'node:fs';
import { ROOT } from './artifacts.js';
import { builtGraph, isLayerGraph, LAYER_GRAPHS, workspacesNamed, type LayerGraphSpec } from './repo-graph.js';

const name = process.argv[2] ?? '';
const hold = process.argv[3];
if (!isLayerGraph(name)) throw new Error(`usage: tsx tests/coupling/graph-cli.ts <${Object.keys(LAYER_GRAPHS).join(' | ')}> [file to hold the graph at]`);
const started = Date.now();
const spec: LayerGraphSpec = LAYER_GRAPHS[name];
const built = builtGraph(ROOT, workspacesNamed(spec.workspaces), spec.detail);
if (hold) linkSync(built.file, hold);
const how = built.reused ? `, ${built.reused.workspaces} of ${built.reused.of} workspaces reused` : '';
console.log(`the ${name} graph, ${Object.keys(built.graph.units).length} units, in ${((Date.now() - started) / 1000).toFixed(1)} s${how}${hold ? `, held at ${hold}` : ''}`);
