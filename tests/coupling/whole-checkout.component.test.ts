import { describe, expect, it } from 'vitest';
import { layerOf } from '../lib/owed.js';
import { HASHED_PATHS, ROOT } from './artifacts.js';
import { fileHashes } from './impact.js';
import { testFilesIn } from './rerun.js';
import { WHOLE_CHECKOUT, wholeCheckoutIn } from './whole-checkout.js';

describe('the tests of this repository named as reading the whole checkout', () => {
  it('are each a test file the plan can run, named once with what it reads, and none a unit, which ship runs whole', () => {
    const tests = WHOLE_CHECKOUT.map(({ test }) => test);
    expect(wholeCheckoutIn(testFilesIn(fileHashes(ROOT, HASHED_PATHS)))).toEqual(tests);
    expect(tests).toContain('tests/lib/pins.integration.test.ts');
    expect(new Set(tests).size).toBe(tests.length);
    expect(tests.filter((test) => layerOf(test) === 'unit')).toEqual([]);
    expect(WHOLE_CHECKOUT.filter(({ reads }) => reads.trim() === '')).toEqual([]);
  });
});
