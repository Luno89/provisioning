import { defineConfig } from 'vitest/config';
import { tiers } from '../../tests/tiers/projects.js';

const [, integration] = tiers({ include: [], integration: { globalSetup: ['./vitest.global-setup.ts', '../../packages/environments/testing/temporal-setup.ts'], setupFiles: ['./vitest.setup.ts'] } });

export const mutationTestsOf = (name: string, include: string[]) => defineConfig({
  test: { ...integration!.test, name, globals: true, environment: 'node', include },
});
