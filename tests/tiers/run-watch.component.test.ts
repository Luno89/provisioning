import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { alive, runOf } from '@koala/environments';
import { untilFileSays } from '@koala/environments/testing/watch-file';
import { freshPlaces } from '../lib/fresh-places.js';
import { here } from '../lib/processes.js';
import { innerRunEnv } from './inner-run.js';
import { RUNS_CHECKOUT } from './own-run.js';
import { SWEEP_CHECKOUT, sweepFixture, TSX } from './sweep-fixtures.js';
import { TIMED_LOCKS } from './timed-lock.js';

const aPlace = freshPlaces('run-watch-');
const WATCH = join(import.meta.dirname, 'run-watch.ts');

describe('the watcher of a run that starts clusters', () => {
  it('waits while the run lives, and once it is killed removes the Mongo it held and its folders, with no other run started', async () => {
    const place = aPlace();
    const [root, disk, said] = [join(place, 'koala-tests'), join(place, 'disk'), join(place, 'said', 'held.json')];
    mkdirSync(join(place, 'said'));
    const owner = spawn(TSX, [sweepFixture('holds-a-mongo.ts'), root, disk, said], { cwd: SWEEP_CHECKOUT, env: { ...process.env, ...innerRunEnv() }, stdio: 'inherit' });
    const ownerEnded = new Promise<string>((done) => owner.once('exit', (code, signal) => done(`the run holding the Mongo ended (${code ?? signal ?? 'unknown'})`)));
    await untilFileSays(said, /mongod/, ownerEnded);
    const held = JSON.parse(await readFile(said, 'utf8')) as { owner: number; mongod: number; dbPath: string; folder: string };
    const run = await runOf(held.owner, root, RUNS_CHECKOUT);
    const watching = here.run({ command: TSX, args: [WATCH, JSON.stringify({ run, leftovers: { containers: false, disk } })], cwd: SWEEP_CHECKOUT, env: innerRunEnv({ [TIMED_LOCKS]: join(place, 'locks') }) });
    expect(await alive(held.mongod)).toBe(true);
    process.kill(held.owner, 'SIGKILL');
    const watched = await watching;
    expect(watched.code, watched.stdout + watched.stderr).toBe(0);
    expect(watched.stdout).toContain(`test run ${held.owner} was killed, and what it left is removed`);
    expect(await alive(held.mongod)).toBe(false);
    expect(existsSync(held.dbPath)).toBe(false);
    expect(existsSync(held.folder)).toBe(false);
  });

  it('leaves everything alone after a run that removed what it made', async () => {
    const place = aPlace();
    const run = { root: join(place, 'koala-tests'), checkout: RUNS_CHECKOUT, pid: 2 ** 22 + 1, started: '1' };
    const watched = await here.run({ command: TSX, args: [WATCH, JSON.stringify({ run, leftovers: { containers: false, disk: join(place, 'disk') } })], cwd: SWEEP_CHECKOUT, env: innerRunEnv({ [TIMED_LOCKS]: join(place, 'locks') }) });
    expect(watched.stdout + watched.stderr).toBe(`test run ${run.pid} removed what it made\n`);
    expect(existsSync(join(place, 'locks'))).toBe(false);
  });
});
