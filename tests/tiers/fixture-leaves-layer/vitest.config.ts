import { defineConfig } from 'vitest/config';
import { OWN_PROCESSES, REPORTERS, timeLimits } from '../projects.js';

export default defineConfig({
  test: { name: 'component', include: ['*.leaves.ts'], globalSetup: ['./place.ts'], setupFiles: [OWN_PROCESSES, './wipe.setup.ts'], reporters: REPORTERS, ...timeLimits('unit') },
});
