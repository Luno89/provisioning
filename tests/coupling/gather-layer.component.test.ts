import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { alive } from '@koala/environments';
import { freshPlaces } from '../lib/fresh-places.js';
import { innerRunEnv } from '../tiers/inner-run.js';
import { thisRun } from '../tiers/run-stamp.js';
import { gatherLayer } from './gather-layer.js';

const aPlace = freshPlaces('gather-layer-');

describe('a layer the gather runs', () => {
  it('is stopped at twice its budget when it never ends, failing and naming the layer, and leaves nothing of it running', async () => {
    const place = aPlace();
    const started = join(place, 'started');
    writeFileSync(started, '');
    const log = join(place, 'unit.log');
    const ran = await gatherLayer({ folder: join(import.meta.dirname, 'fixture-gather-hangs'), script: 'test:unit', log, env: { ...process.env, ...innerRunEnv({ KOALA_TEST_RUNS: join(place, 'runs'), FIXTURE_STARTED_IN: started }) }, parent: { ...(await thisRun(process.env)), root: join(place, 'koala-tests') }, leftovers: { containers: false, disk: join(place, 'disk') }, budget: 1 });
    expect(ran.passed).toBe(false);
    expect(ran.failed).toContain('the unit layer was stopped at 2 s, its hang limit, twice its 1 s budget, before any of its files had started');
    expect(readFileSync(log, 'utf8')).toContain('the unit layer was stopped at 2 s, its hang limit');
    const pids = readFileSync(started, 'utf8').split('\n').filter(Boolean).map(Number);
    expect(pids).toHaveLength(1);
    expect(await Promise.all(pids.map((pid) => alive(pid)))).toEqual([false]);
  });

  it('keeps what its tests ran past their budget, as the layer\'s own record', async () => {
    const place = aPlace();
    const log = join(place, 'unit.log');
    const ran = await gatherLayer({ folder: join(import.meta.dirname, 'fixture-gather-over'), script: 'test:unit', log, env: { ...process.env, ...innerRunEnv({ KOALA_TEST_RUNS: join(place, 'runs') }) }, parent: { ...(await thisRun(process.env)), root: join(place, 'koala-tests') }, leftovers: { containers: false, disk: join(place, 'disk') } });
    expect(ran.passed).toBe(true);
    expect(ran.over).toBe('a.test.ts > one: 12 s, past the 1 s budget of a unit test\n');
  });
});
