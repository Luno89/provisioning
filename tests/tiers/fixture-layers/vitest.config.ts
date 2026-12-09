import { defineConfig } from 'vitest/config';
import { REPORTERS, timeLimits } from '../projects.js';

export default defineConfig({
  test: {
    reporters: REPORTERS,
    projects: [
      { extends: true, test: { name: 'unit', ...timeLimits('unit'), include: ['*.unit.fixture.ts'] } },
      { extends: true, test: { name: 'component', ...timeLimits('component'), include: ['*.component.fixture.ts'] } },
    ],
  },
});
