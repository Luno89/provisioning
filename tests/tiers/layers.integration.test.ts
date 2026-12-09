import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { here } from '../lib/processes.js';
import { innerRunEnv } from './inner-run.js';

const FIXTURE = join(import.meta.dirname, 'fixture-layers');
const COMPONENT_KEY = 'tests/tiers/fixture-layers/slow.component.fixture.ts > a component workload > takes eleven seconds';

const run = (project: string, files: string[] = []) =>
  here.run({ command: resolve(import.meta.dirname, '../../node_modules/.bin/vitest'), args: ['run', '--project', project, ...files], cwd: FIXTURE, env: innerRunEnv() });

describe('a test over its speed budget', () => {
  it('passes a component test that takes more than ten seconds, and the run reports it with its time and budget', async () => {
    const ran = await run('component');
    expect(ran.code, ran.stdout + ran.stderr).toBe(0);
    expect(ran.stdout).toMatch(new RegExp(`${COMPONENT_KEY}: 1\\d s, past the 10 s budget of a component test, over budget \\(reported until a baseline\\)`));
  });

  it('passes a unit test that takes more than a second, and the run reports it with its time and budget', async () => {
    const ran = await run('unit', ['slow.unit.fixture.ts']);
    expect(ran.code, ran.stdout + ran.stderr).toBe(0);
    expect(ran.stdout).toMatch(/tests\/tiers\/fixture-layers\/slow\.unit\.fixture\.ts > a unit workload > takes a second and a half: 1\.\d s, past the 1 s budget of a unit test, over budget \(reported until a baseline\)/);
  });
});
