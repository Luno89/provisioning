import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { alive, processEnded } from '@koala/environments';
import { clockFrom } from '../lib/clock-from.js';
import { freshPlaces } from '../lib/fresh-places.js';
import { innerRunEnv } from './inner-run.js';
import { runLayerProcess } from './layer-process.js';
import { thisRun } from './run-stamp.js';

const aPlace = freshPlaces('layer-process-');

const TWO_PROGRAMS = 'sleep 1000 & echo "$$ $!" > "$FIXTURE_STARTED_IN"; wait';

describe('a layer stopped at the limit the person set', () => {
  it('is over only once every program it had started has ended, however long one takes to go', async () => {
    const place = aPlace();
    const started = join(place, 'started');
    writeFileSync(started, '');
    const happened: string[] = [];
    let letGo!: () => void;
    const held = new Promise<void>((done) => { letGo = done; });
    let asked!: () => void;
    const waitedFor = new Promise<void>((done) => { asked = done; });
    const ran = runLayerProcess({
      layer: 'unit', workspace: 'a fixture', command: 'sh', args: ['-c', TWO_PROGRAMS], cwd: place, env: { ...process.env, ...innerRunEnv({ KOALA_TEST_RUNS: join(place, 'runs'), FIXTURE_STARTED_IN: started }) }, stdio: 'ignore',
      parent: { ...(await thisRun(process.env)), root: join(place, 'koala-tests') }, leftovers: { containers: false, disk: join(place, 'disk') },
      limit: { seconds: 0.05, setBy: 'the test' }, limitClock: clockFrom(() => readFileSync(started, 'utf8') !== '', 50),
      programEnded: async (pid, what) => { asked(); await held; await processEnded(pid, what); },
    }).then((ended) => { happened.push('the layer was over'); return ended; });
    await Promise.race([waitedFor, ran]);
    happened.push('its last program ended');
    letGo();
    expect(await ran).toEqual({ stopped: expect.stringContaining('the unit layer of a fixture: stopped at 50 ms, the limit the test sets') as string });
    expect(happened).toEqual(['its last program ended', 'the layer was over']);
    const pids = readFileSync(started, 'utf8').trim().split(' ').map(Number);
    expect(pids).toHaveLength(2);
    expect(await Promise.all(pids.map((pid) => alive(pid)))).toEqual([false, false]);
  });
});
