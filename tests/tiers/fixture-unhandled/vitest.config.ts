import { defineConfig } from 'vitest/config';
import { REPORTERS, timeLimits } from '../projects.js';

export default defineConfig({
  test: { name: 'unit', ...timeLimits('unit'), include: ['*.leaks.ts'], reporters: REPORTERS },
});
