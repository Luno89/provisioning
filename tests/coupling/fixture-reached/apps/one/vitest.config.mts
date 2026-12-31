import { defineConfig } from 'vitest/config';
import { REPORTERS, timeLimits } from '../../../../tiers/projects.js';

export default defineConfig({
  test: {
    reporters: REPORTERS,
    projects: [
      { extends: true, test: { name: 'unit', ...timeLimits('unit'), include: ['src/*.test.mjs'], exclude: ['src/*.component.test.mjs', 'src/*.integration.test.mjs'] } },
      { extends: true, test: { name: 'component', ...timeLimits('component'), include: ['src/*.component.test.mjs'] } },
      { extends: true, test: { name: 'integration', ...timeLimits('integration'), include: ['src/*.integration.test.mjs'] } },
    ],
  },
});
