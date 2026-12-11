import { describe, expect, it } from 'vitest';
import { layerPlace } from './layer-place.js';

describe('where a layer\'s own Mongo or Temporal lives in its run\'s folder', () => {
  it('is named for its project, so two layers in one vitest never share a place', () => {
    expect(layerPlace('mongo', 'integration', '/run')).toBe('/run/mongo-integration');
    expect(layerPlace('mongo', 'container', '/run')).not.toBe(layerPlace('mongo', 'integration', '/run'));
  });

  it('is the piece\'s own name when the vitest runs one project with no name', () => {
    expect(layerPlace('mongo', '', '/run')).toBe('/run/mongo');
    expect(layerPlace('temporal', '', '/run')).toBe('/run/temporal');
  });
});
