import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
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

const held = mkdtempSync(join(tmpdir(), 'layer-graph-'));
afterAll(() => { rmSync(held, { recursive: true, force: true }); });

describe('a test reading one of the repository graphs its layer builds', () => {
  it('refuses, naming the setup that builds it, when the layer built no graphs', () => {
    expect(() => layerGraphOf('ends', undefined)).toThrow(NO_LAYER_GRAPH('ends'));
  });

  it('refuses, naming the setup that builds it, when the layer built other graphs only', () => {
    expect(() => layerGraphOf('flows', { ends: join(held, 'ends.json'), trace: join(held, 'trace.json') })).toThrow(/the repository's flows graph was not built for this run: the layer's repo-graphs setup \(tests\/coupling\/graph-setup\.ts\)/);
  });

  it('counts the refusal as the layer setup\'s failure, never the test\'s', () => {
    expect(isSetupFailure(thrownBy(() => layerGraphOf('trace', { ends: join(held, 'ends.json') })))).toBe(true);
  });

  it('reads the very graph its layer\'s setup held for it, whatever the checkout became since, and builds nothing', () => {
    const file = join(held, 'trace.json');
    const graph = { units: { 'apps/backend/src/one.ts#one': { file: 'apps/backend/src/one.ts' } }, edges: [] };
    writeFileSync(file, JSON.stringify(graph));
    expect(layerGraphOf('trace', { trace: file })).toEqual(graph);
  });

  it('refuses as the setup\'s failure, naming the file, when the graph its setup held is gone', () => {
    const gone = join(held, 'gone.json');
    const thrown = thrownBy(() => layerGraphOf('ends', { ends: gone }));
    expect(isSetupFailure(thrown)).toBe(true);
    expect((thrown as Error).message).toContain(gone);
  });
});
