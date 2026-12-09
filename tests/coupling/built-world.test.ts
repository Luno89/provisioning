import { describe, expect, it } from 'vitest';
import { builtWorld, NO_BUILT_WORLD } from './built-world.js';

describe('a test reading the Temporal world its layer builds', () => {
  it('refuses, naming the setup that builds it, when none was built', () => {
    expect(() => builtWorld()).toThrow(NO_BUILT_WORLD);
    expect(NO_BUILT_WORLD).toContain('apps/backend/vitest.world-setup.ts');
  });
});
