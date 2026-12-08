import { defineConfig } from 'vitest/config';
import { REPORTERS, tiers } from '../../tests/tiers/projects.js';

const TEMPORAL = '../environments/testing/temporal-setup.ts';

export default defineConfig({
  test: { reporters: REPORTERS, testTimeout: 0, projects: tiers({ include: ['src/**/*.test.{ts,mjs}', 'scripts/**/*.test.{ts,mjs}', 'test/**/*.test.{ts,mjs}', 'testing/**/*.test.ts'], container: { globalSetup: [TEMPORAL] }, integration: { globalSetup: [TEMPORAL] } }) },
});
