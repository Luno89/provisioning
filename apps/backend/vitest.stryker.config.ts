import { defineConfig } from 'vitest/config';
import { timeLimits } from '../../tests/tiers/projects.js';

export default defineConfig({
  test: { ...timeLimits('unit'), globals: true, environment: 'node', include: ['src/infrastructure/lib/**/*.test.ts'], exclude: ['src/**/*.integration.test.ts'], expect: { requireAssertions: true } },
});
