import { defineConfig } from 'vitest/config';
import { REPORTERS, timeLimits } from '../projects.js';

export default defineConfig({
  test: { name: 'component', ...timeLimits('unit'), include: ['*.runs.ts'], setupFiles: ['./wipe.setup.ts'], reporters: REPORTERS },
});
