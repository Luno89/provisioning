import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    root: import.meta.dirname,
    include: ['*.fixture.ts'],
    testTimeout: 0,
    hookTimeout: 0,
    globalSetup: ['../../../../../../packages/environments/testing/world-setup.ts', './read-only-mongo.ts', '../../../../vitest.global-setup.ts'],
  },
});
