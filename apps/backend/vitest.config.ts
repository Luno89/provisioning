import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { REPORTERS, tiers } from '../../tests/tiers/projects.js';
import { COMPONENT_SETUPS, OPTIONAL_SETUPS } from './vitest.setups.js';

const TEMPORAL = fileURLToPath(import.meta.resolve('@koala/environments/testing/temporal-setup'));

export default defineConfig({
  test: {
    reporters: REPORTERS,
    globals: true,
    environment: 'node',
    projects: tiers({
      include: ['src/**/*.test.ts', '../../tests/lib/*.test.ts', '../../tests/lint/*.test.ts', '../../tests/coupling/*.test.ts', '../../tests/copies/*.test.ts','../../tests/alignment/*.test.ts', '../../tests/tiers/*.test.ts', '../../tests/root-steps/*.test.ts'],
      component: { globalSetup: ['./vitest.global-setup.ts'], optional: COMPONENT_SETUPS, setupFiles: ['./vitest.setup.ts', './vitest.world-setup.ts'] },
      container: { globalSetup: ['./vitest.global-setup.ts', TEMPORAL], optional: { ...OPTIONAL_SETUPS, 'root-base': { globalSetup: '../../tests/root-steps/root-base-setup.ts' } }, setupFiles: ['./vitest.setup.ts', './vitest.temporal.setup.ts'] },
      integration: { globalSetup: ['./vitest.global-setup.ts', TEMPORAL], optional: OPTIONAL_SETUPS, setupFiles: ['./vitest.setup.ts', './vitest.temporal.setup.ts'] },
    }),
  },
});
