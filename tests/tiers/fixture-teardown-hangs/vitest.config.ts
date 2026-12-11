import { defineConfig } from 'vitest/config';
import { REPORTERS, SETUP_LIMIT_END, SETUP_LIMIT_START, timeLimits } from '../projects.js';

export default defineConfig({
  test: {
    reporters: REPORTERS,
    projects: [{ extends: true, test: { name: 'unit', ...timeLimits('unit'), include: ['*.fixture.ts'], globalSetup: [SETUP_LIMIT_START, './teardown-that-never-ends.ts', SETUP_LIMIT_END] } }],
  },
});
