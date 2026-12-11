import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { freshPlaces } from '../lib/fresh-places.js';
import { here } from '../lib/processes.js';
import { innerRunEnv } from '../tiers/inner-run.js';
import { TIMED_LOCKS, timedLockFolder } from '../tiers/timed-lock.js';

const CHECKOUT = resolve(import.meta.dirname, '..', '..');
const TSX = join(CHECKOUT, 'node_modules', '.bin', 'tsx');
const aPlace = freshPlaces('refresh-');

describe('a refresh of the coupling gather', () => {
  it('waits for the lock a timed run holds before it judges or runs anything', async () => {
    const place = aPlace();
    const env = { ...process.env, ...innerRunEnv({ KOALA_TEST_RUNS: join(place, 'runs'), CI: '1', FORCE_COLOR: '0', [TIMED_LOCKS]: join(place, 'locks') }) };
    const holder = new PassThrough();
    let held = '';
    const holding = new Promise<void>((done) => {
      here.start({ command: TSX, args: [join(import.meta.dirname, '../tiers/fixture-lock/hold.ts'), timedLockFolder(env), 'another layer'], cwd: CHECKOUT, env }, { input: holder, heard: { stdout: (chunk) => { held += chunk; if (held.includes('holding as ')) done(); } } });
    });
    await holding;
    let said = '';
    let heard!: () => void;
    const waiting = new Promise<void>((done) => { heard = done; });
    const refresh = here.start({ command: TSX, args: [join(import.meta.dirname, 'refresh.ts')], cwd: CHECKOUT, env }, { group: true, heard: { stdout: (chunk) => { said += chunk; if (said.includes('waiting for the timed-run lock')) heard(); } } });
    try {
      await waiting;
      expect(said.split('\n')[0]).toContain('waiting for the timed-run lock, held by pid ');
    } finally {
      refresh.stop();
      holder.end();
      await refresh.ended;
    }
  });
});
