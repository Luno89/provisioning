import { defineConfig } from 'vitest/config';
import { OWN_PROCESSES, timeLimits } from '../projects.js';

export default defineConfig({
  test: { include: ['*.leaves.ts'], setupFiles: [OWN_PROCESSES], ...timeLimits('unit') },
});
