import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { tiers } from '../../tests/tiers/projects.js';

const TEMPORAL = fileURLToPath(import.meta.resolve('@koala/environments/testing/temporal-setup'));

const [, integration] = tiers({ include: [], integration: { globalSetup: ['./vitest.global-setup.ts', TEMPORAL], setupFiles: ['./vitest.setup.ts', './vitest.temporal.setup.ts'] } });

export const mutationTestsOf = (name: string, include: string[]) => defineConfig({
  test: { ...integration!.test, name, globals: true, environment: 'node', include },
});
