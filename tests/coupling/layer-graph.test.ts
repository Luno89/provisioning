import { describe, expect, it } from 'vitest';
import { isSetupFailure } from '@koala/provision/testing/setup-failed';
import { layerGraphOf, NO_LAYER_GRAPH } from './repo-graph.js';

const thrownBy = (read: () => unknown): unknown => {
  try {
    read();
  } catch (err) {
    return err;
  }
  throw new Error('reading the graph threw nothing');
};

describe('a test reading one of the repository graphs its layer builds', () => {
  it('refuses, naming the setup that builds it, when the layer built no graphs', () => {
    expect(() => layerGraphOf('/nowhere', 'ends', undefined)).toThrow(NO_LAYER_GRAPH('ends'));
  });

  it('refuses, naming the setup that builds it, when the layer built other graphs only', () => {
    expect(() => layerGraphOf('/nowhere', 'flows', ['ends', 'trace'])).toThrow(/the repository's flows graph was not built for this run: the layer's repo-graphs setup \(tests\/coupling\/graph-setup\.ts\)/);
  });

  it('counts the refusal as the layer setup\'s failure, never the test\'s', () => {
    expect(isSetupFailure(thrownBy(() => layerGraphOf('/nowhere', 'trace', ['ends'])))).toBe(true);
  });
});
