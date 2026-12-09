import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { here } from '../lib/processes.js';
import { innerRunEnv } from './inner-run.js';

const FIXTURE = join(import.meta.dirname, 'fixture-layers');
const COMPONENT_KEY = 'tests/tiers/fixture-layers/slow.component.fixture.ts > a component workload > takes eleven seconds';

const run = (project: string, files: string[] = []) =>
  here.run({ command: resolve(import.meta.dirname, '../../node_modules/.bin/vitest'), args: ['run', '--project', project, ...files], cwd: FIXTURE, env: innerRunEnv() });

describe('a test over its budget', () => {
  it('fails a component test that takes more than ten seconds, stopping it at its budget', async () => {
    const ran = await run('component');
    expect(ran.code).toBe(1);
    expect(ran.stdout + ran.stderr).toContain(`${COMPONENT_KEY}: stopped at 10 s, the most a component test may take`);
  });

  it('fails a unit test that takes more than a second, stopping it at its budget', async () => {
    const ran = await run('unit', ['slow.unit.fixture.ts']);
    expect(ran.code).toBe(1);
    expect(ran.stdout + ran.stderr).toContain('tests/tiers/fixture-layers/slow.unit.fixture.ts > a unit workload > takes a second and a half: stopped at 1 s, the most a unit test may take');
  });
});
