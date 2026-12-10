import { defineConfig } from 'vitest/config';
import { timeLimits } from '../../tests/tiers/projects.js';

export default defineConfig({
  test: { ...timeLimits('unit'), include: ['src/**/*.test.ts'], exclude: ['src/**/*.integration.test.ts'] },
});
