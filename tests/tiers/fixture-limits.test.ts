import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const CHECKOUT = join(import.meta.dirname, '..', '..');

const CONFIGS = [
  'tests/tiers/fixture-fail/vitest.config.ts',
  'tests/tiers/fixture-guards/vitest.config.ts',
  'tests/tiers/fixture-run-ends/vitest.config.ts',
  'apps/backend/vitest.stryker.config.ts',
  'packages/provision/vitest.stryker.config.ts',
];

interface Limits { testTimeout?: number; hookTimeout?: number }
interface Config { test?: Limits & { projects?: { test?: Limits }[] } }

const missing = (limits: Limits | undefined): string[] => [limits?.testTimeout === undefined ? 'testTimeout' : '', limits?.hookTimeout === undefined ? 'hookTimeout' : ''].filter(Boolean);

describe('a config that runs fixture or mutation tests', () => {
  it.each(CONFIGS)('gives its tests the hang limits of their layer: %s', async (file) => {
    const config = (await import(pathToFileURL(join(CHECKOUT, file)).href) as { default: Config }).default;
    const projects = config.test?.projects;
    const lacking = projects ? projects.flatMap((project, at) => missing(project.test).map((name) => `project ${at} has no ${name}`)) : missing(config.test).map((name) => `it has no ${name}`);
    expect(lacking).toEqual([]);
  });
});
