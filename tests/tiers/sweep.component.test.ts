import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { alive } from '@koala/environments';
import { caddy } from '@koala/environments/caddy';
import { mongo } from '@koala/environments/mongo';
import { temporal } from '@koala/environments/temporal';
import { k3s } from '@koala/environments/testing';
import { untilFileSays } from '@koala/environments/testing/watch-file';
import { freshPlaces } from '../lib/fresh-places.js';
import { here } from '../lib/processes.js';
import { innerRunEnv } from './inner-run.js';
import { SWEEP_CHECKOUT, sweepFixture, TSX } from './sweep-fixtures.js';

const aPlace = freshPlaces('sweep-component-');

describe('the runner\'s sweep, in a process that loaded no dependency', () => {
  it('loads the registry once, whether a root file imports it or import() loads a dependency\'s module', async () => {
    const ran = await here.run({ command: TSX, args: [sweepFixture('one-registry.ts')], cwd: SWEEP_CHECKOUT, env: innerRunEnv() });
    expect(ran.code, ran.stdout + ran.stderr).toBe(0);
    expect(JSON.parse(ran.stdout)).toEqual({ sameModule: true, seesImported: true });
  });

  it('describes a record of every dependency by the module the record names', async () => {
    const records = [mongo, temporal, caddy, k3s].map((one) => ({ description: one.id, module: one.module }));
    const ran = await here.run({ command: TSX, args: [sweepFixture('describes.ts'), JSON.stringify(records)], cwd: SWEEP_CHECKOUT, env: innerRunEnv() });
    expect(ran.code, ran.stdout + ran.stderr).toBe(0);
    expect(JSON.parse(ran.stdout) as Record<string, boolean>).toEqual({ [mongo.id]: true, [temporal.id]: true, [caddy.id]: true, [k3s.id]: true });
  });

  it('stops the mongod a run killed while holding it left, removes its data and its folder', async () => {
    const place = aPlace();
    const [root, disk, said] = [join(place, 'koala-tests'), join(place, 'disk'), join(place, 'said', 'held.json')];
    mkdirSync(join(place, 'said'));
    const owner = spawn(TSX, [sweepFixture('holds-a-mongo.ts'), root, disk, said], { cwd: SWEEP_CHECKOUT, env: { ...process.env, ...innerRunEnv() }, stdio: 'inherit' });
    const ownerEnded = new Promise<string>((done) => owner.once('exit', (code, signal) => done(`the run holding the Mongo ended (${code ?? signal ?? 'unknown'})`)));
    await untilFileSays(said, /mongod/, ownerEnded);
    const held = JSON.parse(await readFile(said, 'utf8')) as { owner: number; mongod: number; dbPath: string; folder: string };
    expect(await alive(held.mongod)).toBe(true);
    process.kill(held.owner, 'SIGKILL');
    await ownerEnded;
    expect(await alive(held.owner)).toBe(false);
    const ran = await here.run({ command: TSX, args: [sweepFixture('sweeps-once.ts'), root, disk], cwd: SWEEP_CHECKOUT, env: innerRunEnv() });
    expect(ran.code, ran.stdout + ran.stderr).toBe(0);
    expect(ran.stdout).toContain('the sweep ended');
    expect(await alive(held.mongod)).toBe(false);
    expect(existsSync(held.dbPath)).toBe(false);
    expect(existsSync(held.folder)).toBe(false);
  });
});
