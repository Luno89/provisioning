import { describe, expect, it } from 'vitest';
import { TEST_BUDGET, type Tier } from '../lib/timings.js';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { ALLOWED_OUTSIDE, REFUSED_IN } from './outside-list.js';

const CHECKOUT = resolve(import.meta.dirname, '..', '..');

describe('the calls outside that are allowed', () => {
  it('each name a test that exists or one layer\'s setup, the host and why', () => {
    expect(ALLOWED_OUTSIDE.length).toBeGreaterThan(0);
    for (const call of ALLOWED_OUTSIDE) {
      if ('test' in call) expect(existsSync(resolve(CHECKOUT, call.test)), call.test).toBe(true);
      expect(call.host).not.toBe('');
      expect(call.why.length, call.host).toBeGreaterThan(20);
    }
  });

  it('are none in a layer that may reach nothing outside', () => {
    const layerOf = (call: (typeof ALLOWED_OUTSIDE)[number]) => ('test' in call ? /\.(\w+)\.test\.ts$/.exec(call.test)?.[1] ?? 'unit' : call.setupOf);
    expect(ALLOWED_OUTSIDE.filter((call) => (REFUSED_IN as readonly string[]).includes(layerOf(call)))).toEqual([]);
  });
});

describe('the layers that may reach nothing outside this computer', () => {
  it('are the ones measured reaching nothing; the container and integration layers are still only reported', () => {
    expect(REFUSED_IN).toEqual(['unit', 'component', 'contract', 'dependency']);
    expect((Object.keys(TEST_BUDGET) as Tier[]).filter((layer) => !REFUSED_IN.includes(layer))).toEqual(['container', 'integration']);
  });
});
