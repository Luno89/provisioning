import { inject } from 'vitest';
import type { Graph } from './graph.js';
import { layerGraphOf, type LayerGraph } from './repo-graph.js';

declare module 'vitest' {
  export interface ProvidedContext {
    repoGraphs?: string[];
  }
}

export const layerGraph = (root: string, name: LayerGraph): Graph => layerGraphOf(root, name, inject('repoGraphs'));
