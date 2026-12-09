import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { alive } from '@koala/environments';
import { freshPlaces } from '../lib/fresh-places.js';
import { here } from '../lib/processes.js';
import { SWEEP_LIMIT_ASKED } from '../lib/timings.js';
import { innerRunEnv } from './inner-run.js';
import { runLayerProcess } from './layer-process.js';
import { RUNS_CHECKOUT } from './own-run.js';
import { thisRun } from './run-stamp.js';

const CHECKOUT = resolve(import.meta.dirname, '..', '..');
const TSX = join(CHECKOUT, 'node_modules', '.bin', 'tsx');
const FIXTURES = join(import.meta.dirname, 'fixture-sweep');
const aPlace = freshPlaces('sweep-');

describe('the sweep of what gone test runs left', () => {
  it('is stopped at its hang limit when a removal never ends, naming the sweep and the leftover it was removing', async () => {
    const place = aPlace();
    const ran = await here.run({ command: TSX, args: [join(FIXTURES, 'endless-sweep.ts'), join(place, 'koala-tests'), join(place, 'disk')], cwd: CHECKOUT, env: { ...innerRunEnv({ KOALA_TEST_RUNS: join(place, 'status') }), [SWEEP_LIMIT_ASKED]: '2' } });
    expect(ran.code, ran.stdout + ran.stderr).toBe(1);
    expect(ran.stdout).not.toContain('the sweep ended');
    expect(ran.stderr).toContain('the sweep of what gone test runs left was stopped at 2 s, its hang limit, in its step the sweep of what gone test runs left › ');
    expect(ran.stderr).toContain('the test file never-removed whose removal never ends');
  });
});

describe('a layer that ends on its own', () => {
  it('has what its run left stopped by the sweep before its runner goes on', async () => {
    const place = aPlace();
    const leftIn = join(place, 'left');
    const parent = { ...(await thisRun(process.env)), root: join(place, 'koala-tests'), checkout: RUNS_CHECKOUT };
    const ended = await runLayerProcess({ layer: 'unit', budget: 60, command: TSX, args: [join(FIXTURES, 'leaves-a-process.ts')], cwd: CHECKOUT, env: { ...process.env, ...innerRunEnv({ KOALA_TEST_RUNS: join(place, 'status'), TMPDIR: place, FIXTURE_LEFT_IN: leftIn }) }, stdio: 'ignore', parent, leftovers: { containers: false, disk: join(place, 'disk') } });
    expect(ended).toEqual({ code: 1 });
    const left = Number(readFileSync(leftIn, 'utf8'));
    expect(await alive(left)).toBe(false);
  });
});
