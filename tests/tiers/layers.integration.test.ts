import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { freshPlaces } from '../lib/fresh-places.js';
import { here } from '../lib/processes.js';

const FIXTURE = join(import.meta.dirname, 'fixture-layers');
const aPlace = freshPlaces('layers-');
const COMPONENT_KEY = 'tests/tiers/fixture-layers/slow.component.fixture.ts > a component workload > takes eleven seconds';

const run = (project: string, list: Record<string, number>, files: string[] = []) => {
  const file = join(aPlace(), 'slow.json');
  writeFileSync(file, JSON.stringify(list));
  return here.run({ command: resolve(import.meta.dirname, '../../node_modules/.bin/vitest'), args: ['run', '--project', project, ...files], cwd: FIXTURE, env: { KOALA_SLOW_LIST: file } });
};


describe('a test over its budget', () => {
  it('fails a component test that takes more than ten seconds, stopping it at its budget', async () => {
    const ran = await run('component', {});
    expect(ran.code).toBe(1);
    expect(ran.stdout + ran.stderr).toContain(`${COMPONENT_KEY}: stopped at 10 s, the most a component test may take`);
  });

  it('stops a test on the slow list at its budget all the same, since the list raises no limit', async () => {
    const ran = await run('component', { [COMPONENT_KEY]: 1 });
    expect(ran.code).toBe(1);
    expect(ran.stdout + ran.stderr).toContain(`${COMPONENT_KEY}: stopped at 10 s, the most a component test may take`);
  });

  it('fails a unit test that takes more than a second, stopping it at its budget', async () => {
    const ran = await run('unit', {}, ['slow.unit.fixture.ts']);
    expect(ran.code).toBe(1);
    expect(ran.stdout + ran.stderr).toContain('tests/tiers/fixture-layers/slow.unit.fixture.ts > a unit workload > takes a second and a half: stopped at 1 s, the most a unit test may take');
  });

  it('names a listed test that ran within its budget, so the list can be pruned', async () => {
    const ran = await run('unit', { 'tests/tiers/fixture-layers/fast.unit.fixture.ts > a quick unit workload > ends at once': 1, 'tests/tiers/fixture-layers/fast.unit.fixture.ts > a quick unit workload > gone': 1 }, ['fast.unit.fixture.ts']);
    expect(ran.code).toBe(0);
    expect(ran.stdout + ran.stderr).toContain('fast.unit.fixture.ts > a quick unit workload > gone');
  });
});
