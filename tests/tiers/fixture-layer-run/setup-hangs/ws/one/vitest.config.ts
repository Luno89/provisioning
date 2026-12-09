import { defineConfig } from 'vitest/config';
import { REPORTERS, STATUS_SETUP, timeLimits } from '../../../../projects.js';

export default defineConfig({
  test: {
    reporters: REPORTERS,
    projects: [{ extends: true, test: { name: 'unit', ...timeLimits('unit'), include: ['*.fixture.ts'], setupFiles: [STATUS_SETUP], globalSetup: ['./setup-that-hangs.ts'] } }],
  },
});
