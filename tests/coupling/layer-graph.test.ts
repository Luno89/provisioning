import { describe, expect, it } from 'vitest';
import { layerGraphOf, NO_LAYER_GRAPH } from './repo-graph.js';

describe('a test reading one of the repository graphs its layer builds', () => {
  it('refuses, naming the setup that builds it, when the layer built no graphs', () => {
    expect(() => layerGraphOf('/nowhere', 'ends', undefined)).toThrow(NO_LAYER_GRAPH('ends'));
  });

  it('refuses, naming the setup that builds it, when the layer built other graphs only', () => {
    expect(() => layerGraphOf('/nowhere', 'flows', ['ends', 'trace'])).toThrow(/the repository's flows graph was not built for this run: the layer's repo-graphs setup \(tests\/coupling\/graph-setup\.ts\)/);
  });
});
