import { defineConfig } from 'vitest/config';
import { timeLimits } from '../projects.js';

export default defineConfig({
  test: {
    root: import.meta.dirname,
    ...timeLimits('integration'),
    include: ['*.fixture.ts'],
    globalSetup: ['../../../packages/environments/testing/world-setup.ts', './read-only-mongo.ts', '../../../apps/backend/vitest.global-setup.ts'],
  },
});
