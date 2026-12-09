import { defineConfig } from 'vitest/config';
import { REPORTERS, tiers } from '../projects.js';

export default defineConfig({
  test: { reporters: REPORTERS, projects: tiers({ include: ['*.test.mts'], component: { globalSetup: ['./stamp-at-import.ts'] } }) },
});
