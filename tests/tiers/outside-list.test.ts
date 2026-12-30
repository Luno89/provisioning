import { describe, expect, it } from 'vitest';
import { TEST_BUDGET, type Tier } from '../lib/timings.js';
import { REFUSED_IN } from './outside-list.js';

describe('the layers that may reach nothing outside this computer', () => {
  it('are the ones measured reaching nothing; the container and integration layers are still only reported', () => {
    expect(REFUSED_IN).toEqual(['unit', 'component', 'contract', 'dependency']);
    expect((Object.keys(TEST_BUDGET) as Tier[]).filter((layer) => !REFUSED_IN.includes(layer))).toEqual(['container', 'integration']);
  });
});
