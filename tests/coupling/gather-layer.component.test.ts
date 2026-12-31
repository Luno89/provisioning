import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { alive } from '@koala/environments';
import { clockFrom } from '../lib/clock-from.js';
import { freshPlaces } from '../lib/fresh-places.js';
import { innerRunEnv } from '../tiers/inner-run.js';
import { thisRun } from '../tiers/run-stamp.js';
import { gatherLayer } from './gather-layer.js';
import { GROUP } from '../lib/test-runs.js';

const aPlace = freshPlaces('gather-layer-');

describe('a layer the gather runs', () => {
  it('is stopped at the limit the person set when it never ends, failing and naming the layer, and leaves nothing of it running', async () => {
    const place = aPlace();
    const started = join(place, 'started');
    writeFileSync(started, '');
    const log = join(place, 'unit.log');
    const ran = await gatherLayer({ folder: join(import.meta.dirname, 'fixture-gather-hangs'), script: 'test:unit', log, env: { ...process.env, ...innerRunEnv({ KOALA_TEST_RUNS: join(place, 'runs'), FIXTURE_STARTED_IN: started }) }, parent: { ...(await thisRun(process.env)), root: join(place, 'koala-tests') }, leftovers: { containers: false, disk: join(place, 'disk') }, limit: { seconds: 0.05, setBy: 'the test' }, limitClock: clockFrom(() => readFileSync(started, 'utf8') !== '', 50) });
    expect(ran.passed).toBe(false);
    expect(ran.failed).toMatch(/^the unit layer of tests\/coupling\/fixture-gather-hangs, gathered: stopped at 50 ms, the limit the test sets; [^\n]*, before any of its files had started\n/);
    expect(readFileSync(log, 'utf8')).toMatch(/the unit layer of tests\/coupling\/fixture-gather-hangs, gathered: stopped at 50 ms, the limit the test sets/);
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

  it('runs in the group of the gate step that is already watching, so its progress shows on the gate\'s console and not only in the step\'s log', async () => {
    const place = aPlace();
    const group = join(place, 'group');
    const ran = await gatherLayer({ folder: join(import.meta.dirname, 'fixture-gather-group'), script: 'test:unit', log: join(place, 'unit.log'), env: { ...process.env, ...innerRunEnv({ KOALA_TEST_RUNS: join(place, 'runs'), FIXTURE_GROUP_IN: group }), [GROUP]: 'the-gate-step-watching' }, parent: { ...(await thisRun(process.env)), root: join(place, 'koala-tests') }, leftovers: { containers: false, disk: join(place, 'disk') } });
    expect(ran.passed).toBe(true);
    expect(readFileSync(group, 'utf8')).toBe('the-gate-step-watching');
  });

  it('watches its own run when no gate step does', async () => {
    const place = aPlace();
    const group = join(place, 'group');
    const { [GROUP]: _outer, ...env } = { ...process.env, ...innerRunEnv({ KOALA_TEST_RUNS: join(place, 'runs'), FIXTURE_GROUP_IN: group }) };
    await gatherLayer({ folder: join(import.meta.dirname, 'fixture-gather-group'), script: 'test:unit', log: join(place, 'unit.log'), env, parent: { ...(await thisRun(process.env)), root: join(place, 'koala-tests') }, leftovers: { containers: false, disk: join(place, 'disk') } });
    expect(readFileSync(group, 'utf8')).toMatch(/^[0-9a-f-]{36}$/);
  });
});
