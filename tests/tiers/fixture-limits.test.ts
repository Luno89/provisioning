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

const clocked = (limits: Limits | undefined): string[] => [limits?.testTimeout === 0 ? '' : `testTimeout is ${limits?.testTimeout}`, limits?.hookTimeout === 0 ? '' : `hookTimeout is ${limits?.hookTimeout}`].filter(Boolean);

describe('a config that runs fixture or mutation tests', () => {
  it.each(CONFIGS)('never lets vitest stop a test or hook by its own clock: %s', async (file) => {
    const config = (await import(pathToFileURL(join(CHECKOUT, file)).href) as { default: Config }).default;
    const projects = config.test?.projects;
    const lacking = projects ? projects.flatMap((project, at) => clocked(project.test).map((said) => `project ${at}: ${said}`)) : clocked(config.test);
    expect(lacking).toEqual([]);
  });
});
