import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { REPORTERS, tiers } from '../../tests/tiers/projects.js';

const TEMPORAL = fileURLToPath(import.meta.resolve('@koala/environments/testing/temporal-setup'));

export default defineConfig({
  test: { reporters: REPORTERS, testTimeout: 0, projects: tiers({ include: ['src/**/*.test.{ts,mjs}', 'scripts/**/*.test.{ts,mjs}', 'test/**/*.test.{ts,mjs}', 'testing/**/*.test.ts'], container: { globalSetup: [TEMPORAL] }, integration: { globalSetup: [TEMPORAL] } }) },
});
