import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { alive } from '@koala/environments';
import { caddy } from '@koala/environments/caddy';
import { mongo } from '@koala/environments/mongo';
import { temporal } from '@koala/environments/temporal';
import { k3s } from '@koala/environments/testing';
import { freshPlaces } from '../lib/fresh-places.js';
import { here } from '../lib/processes.js';
import { innerRunEnv } from './inner-run.js';
import { SWEEP_CHECKOUT, sweepFixture, TSX } from './sweep-fixtures.js';
import { aRunHoldingAMongo, whatIsLeftOf } from './held-mongo.js';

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
    const { root, disk, held, ownerEnded } = await aRunHoldingAMongo(place);
    expect(await alive(held.mongod)).toBe(true);
    process.kill(held.owner, 'SIGKILL');
    await ownerEnded;
    expect(await alive(held.owner)).toBe(false);
    const ran = await here.run({ command: TSX, args: [sweepFixture('sweeps-once.ts'), root, disk], cwd: SWEEP_CHECKOUT, env: innerRunEnv() });
    expect(ran.code, ran.stdout + ran.stderr).toBe(0);
    expect(ran.stdout).toContain('the sweep ended');
    expect(await whatIsLeftOf(held)).toEqual({ mongod: false, dbPath: false, folder: false });
  });

  it('leaves the Mongo of a run killed in another place to the sweep of that place, so two such tests at once do not take each other\'s', async () => {
    const [swept, elsewhere] = await Promise.all([aRunHoldingAMongo(aPlace()), aRunHoldingAMongo(aPlace())]);
    const sweep = ({ root, disk }: typeof swept) => here.run({ command: TSX, args: [sweepFixture('sweeps-once.ts'), root, disk], cwd: SWEEP_CHECKOUT, env: innerRunEnv() });
    for (const { held } of [swept, elsewhere]) process.kill(held.owner, 'SIGKILL');
    await Promise.all([swept.ownerEnded, elsewhere.ownerEnded]);

    expect((await sweep(swept)).code).toBe(0);
    expect(await whatIsLeftOf(swept.held)).toEqual({ mongod: false, dbPath: false, folder: false });
    expect(await whatIsLeftOf(elsewhere.held)).toEqual({ mongod: true, dbPath: true, folder: true });

    expect((await sweep(elsewhere)).code).toBe(0);
    expect(await whatIsLeftOf(elsewhere.held)).toEqual({ mongod: false, dbPath: false, folder: false });
  });
});
