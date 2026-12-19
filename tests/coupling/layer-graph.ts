import { inject } from 'vitest';
import type { Graph } from './graph.js';
import { layerGraphOf, type HeldGraphs, type LayerGraph } from './repo-graph.js';

declare module 'vitest' {
  export interface ProvidedContext {
    repoGraphs?: HeldGraphs;
  }
}

export const layerGraph = (name: LayerGraph): Graph => layerGraphOf(name, inject('repoGraphs'));
