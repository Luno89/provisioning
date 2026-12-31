import { defineConfig } from 'vitest/config';
import { REPORTERS, RUNNER, timeLimits } from '../projects.js';

export default defineConfig({
  test: { name: 'unit', ...timeLimits('unit'), include: ['*.runs.ts'], reporters: REPORTERS, runner: RUNNER,...(process.env.FIXTURE_LATE ? { snapshotEnvironment: './late-snapshots.ts' } : {}) },
});
