import { existsSync } from 'node:fs';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { recordingProcesses } from '@koala/engine-core/testing/processes';
import { fakeCommands } from '@koala/provision/testing';
import { scratch } from '../../testing/scratch.js';
import { scriptedMongod } from '../../testing/scripted-mongo.js';
import type { WorldContext } from '../registry.js';
import { composedMongoAdmin, mongo, mongoAnswers, mongoHolderOf, mongoPlaceOf, mongoProcess, mongoGone, mongoWipe, type MongoPlace } from './mongo.js';
import { REPLICA_SET_NEEDED } from './replica-set.js';

const quiet = { line: () => undefined };

describe('the place a Mongo description is recorded with', () => {
  it('names the binary, folder and port alone, so a described step is always a replica set, whatever else a place carries', () => {
    expect(mongoPlaceOf({ binary: '/b/mongod', dbPath: '/d', port: '1', standalone: 'true', replSet: 'x' })).toEqual({ binary: '/b/mongod', dbPath: '/d', port: '1' });
  });

  it('refuses a place that lacks one, naming what is missing', () => {
    expect(() => mongoPlaceOf({ binary: '/b/mongod' })).toThrow('lacks dbPath, port');
  });
});

describe('a test Mongo process before it is started', () => {
  const { folder } = scratch('koala-mongo-', {});
  const ctx: WorldContext = { commands: fakeCommands(() => undefined) };
  const placed = async (): Promise<MongoPlace> => ({ binary: '/nowhere/mongod', dbPath: join(await folder(), 'db'), port: '27999' });
  const lines = () => { const said: string[] = []; return { said, progress: { line: (text: string) => { said.push(text); } } }; };

  it('answers on loopback at its port', async () => {
    const mongo = mongoProcess(await placed());
    expect(mongo.address()).toBe('127.0.0.1:27999');
    expect(mongo.uri()).toBe('mongodb://127.0.0.1:27999/');
  });

  it('is not running, and has no process to name, saying it is not started', async () => {
    const mongo = mongoProcess(await placed());
    expect(await mongo.running(ctx)).toEqual({ done: false, why: 'the test Mongo is not started' });
    expect(() => mongo.pid()).toThrow('the test Mongo is not started');
    expect(await mongo.ended(ctx, quiet)).toBeUndefined();
    await expect(mongo.ending!(ctx)).rejects.toThrow('the test Mongo is not started');
  });

  it('has no holder of its folder when no mongod holds it, though its lock names a live process of something else', async () => {
    const place = await placed();
    await mkdir(place.dbPath, { recursive: true });
    await writeFile(join(place.dbPath, 'mongod.lock'), `${process.pid}\n`);
    expect(await mongoHolderOf(place)).toBeUndefined();
  });

  it('is stopped with its data kept, saying no Mongo was running for it', async () => {
    const place = await placed();
    await mkdir(place.dbPath, { recursive: true });
    const { said, progress } = lines();
    await mongoProcess(place).stop(ctx, progress);
    expect(existsSync(place.dbPath)).toBe(true);
    expect(said).toEqual([`no test Mongo was running for ${place.dbPath}, its data kept`]);
  });

  it('is removed with its data, through the step its recorded place describes', async () => {
    const place = await placed();
    await mkdir(place.dbPath, { recursive: true });
    const { said, progress } = lines();
    await mongo.step(place).remove(ctx, progress);
    expect(existsSync(place.dbPath)).toBe(false);
    expect(said).toEqual([`stopped the test Mongo and removed ${place.dbPath}`]);
  });

  it('runs mongod at its folder as a replica set on loopback alone, and stops it with its data kept', async () => {
    const place = await placed();
    const streams = recordingProcesses(() => ({ runsUntilStopped: true }));
    const mongo = mongoProcess(place, {}, streams);
    await mongo.start(ctx, quiet);
    expect(streams.ran[0]?.command).toBe('/nowhere/mongod');
    expect(streams.ran[0]?.args).toEqual(['--port', '27999', '--dbpath', place.dbPath, '--replSet', 'rs0', '--bind_ip', '127.0.0.1', '--nounixsocket', '--wiredTigerCacheSizeGB', '0.25', '--wiredTigerEngineConfigString', 'file_manager=(close_idle_time=5,close_scan_interval=2)']);
    expect(await mongo.running(ctx)).toEqual({ done: true });
    expect(mongo.pid()).toEqual(expect.any(Number));
    const { said, progress } = lines();
    await mongo.stop(ctx, progress);
    expect(streams.recorded[0]?.stoppedWith).toBe('SIGTERM');
    expect(said).toEqual([`stopped the test Mongo, its data kept in ${place.dbPath}`]);
    expect(existsSync(place.dbPath)).toBe(true);
  });

  it('runs on its own when asked to stand alone, under the replica set name it is given otherwise', async () => {
    const alone = recordingProcesses(() => ({ runsUntilStopped: true }));
    await mongoProcess(await placed(), { standalone: true }, alone).start(ctx, quiet);
    expect(alone.ran[0]?.args).not.toContain('--replSet');
    const named = recordingProcesses(() => ({ runsUntilStopped: true }));
    await mongoProcess(await placed(), { replSet: 'koala' }, named).start(ctx, quiet);
    expect(named.ran[0]?.args).toEqual(expect.arrayContaining(['--replSet', 'koala']));
  });

  it('tells whoever listens when mongod ends while the run needs it, with what it last said and the room on the disk where it writes', async () => {
    const place = await placed();
    const mongo = mongoProcess(place, {}, recordingProcesses(() => ({ code: 48, stderr: 'starting\naddress already in use\n' })));
    const heard = new Promise<string>((done) => { mongo.onEnded(done); });
    await mongo.start(ctx, quiet);
    expect(await heard).toMatch(new RegExp(`^the test Mongo ended while the run needed it: mongod exited with 48 \\(last said: starting \\| address already in use\\) \\(disk where it writes: ${place.dbPath}, [\\d.]+ [KMGT]?i?B free\\)$`));
  });

  it('cannot start where its folder cannot be made, saying why and how much room the disk under it has', async () => {
    const locked = await folder();
    await chmod(locked, 0o500);
    try {
      const place = { binary: '/nowhere/mongod', dbPath: join(locked, 'inner', 'db'), port: '27999' };
      const failed = await mongoProcess(place).start(ctx, quiet).then(() => undefined, (err: unknown) => err as Error);
      expect(failed?.message).toMatch(new RegExp(`^the test Mongo could not start: EACCES.* \\(disk where it writes: ${place.dbPath}, [\\d.]+ [KMGT]?i?B free\\)$`));
    } finally {
      await chmod(locked, 0o700);
    }
  });
});

describe('whether a Mongo answers as the replica set Koala follows changes on', () => {
  const at = () => '127.0.0.1:27999';

  it('makes a mongod started for a set but not yet one the set its command line names, and answers once it is the primary', async () => {
    const mongod = scriptedMongod({ port: 27999, replSet: 'koala' });
    expect(await mongoAnswers(at, undefined, mongod.clientFor)({})).toEqual({ done: true });
    expect(mongod.initiated).toEqual([{ _id: 'koala', members: [{ _id: 0, host: '127.0.0.1:27999' }] }]);
    expect(mongod.clients()).toEqual({ opened: 1, closed: 1 });
  });

  it('answers a set that has a primary as it is, initiating nothing', async () => {
    const mongod = scriptedMongod({ port: 27999, replSet: 'rs0' });
    await mongoAnswers(at, undefined, mongod.clientFor)({});
    expect(await mongoAnswers(at, undefined, mongod.clientFor)({})).toEqual({ done: true });
    expect(mongod.initiated).toHaveLength(1);
  });

  it('answers when two ask at once, one of them finding the set already initiated', async () => {
    const mongod = scriptedMongod({ port: 27999, replSet: 'rs0' });
    const answers = mongoAnswers(at, undefined, mongod.clientFor);
    expect(await Promise.all([answers({}), answers({})])).toEqual([{ done: true }, { done: true }]);
    expect(mongod.refusedInitiating).toEqual([23]);
    expect(mongod.clients()).toEqual({ opened: 2, closed: 2 });
  });

  it('is not answering, saying how to start it, when mongod runs on its own, and initiates nothing', async () => {
    const mongod = scriptedMongod({ port: 27999 });
    expect(await mongoAnswers(at, undefined, mongod.clientFor)({})).toEqual({ done: false, why: REPLICA_SET_NEEDED });
    expect(mongod.asked).toEqual(['hello']);
    expect(mongod.clients()).toEqual({ opened: 1, closed: 1 });
  });

  it('signs in as the admin it is given, against the admin database', async () => {
    const mongod = scriptedMongod({ port: 27999, replSet: 'rs0' });
    await mongoAnswers(at, async (ctx: { as: string }) => `${ctx.as}:secret@`, mongod.clientFor)({ as: 'root' });
    expect(mongod.uris).toEqual(['mongodb://root:secret@127.0.0.1:27999/?authSource=admin']);
  });
});

describe('signing in to root\'s Mongo as the admin its compose gives it', () => {
  const compose = { program: ['docker', 'compose'] as const, files: ['docker-compose.mongo.yml'], project: 'koala-root' };
  const composing = (environment: Record<string, string>) => fakeCommands((command) => (command.args?.includes('config') ? { stdout: JSON.stringify({ services: { mongodb: { environment } } }) } : undefined));

  it('signs in as that admin, written so a Mongo address carries it whatever its password holds', async () => {
    const commands = composing({ MONGO_INITDB_ROOT_USERNAME: 'root', MONGO_INITDB_ROOT_PASSWORD: 'p@ss/word:1' });
    expect(await composedMongoAdmin(compose)({ commands })).toBe('root:p%40ss%2Fword%3A1@');
  });

  it('is refused, naming what compose lacks and where, when it gives no admin', async () => {
    await expect(composedMongoAdmin(compose)({ commands: composing({ MONGO_INITDB_ROOT_USERNAME: 'root' }) })).rejects.toThrow('compose gives root\'s Mongo no admin to sign in as (MONGO_INITDB_ROOT_USERNAME and MONGO_INITDB_ROOT_PASSWORD in docker-compose.mongo.yml)');
  });
});

describe('wiping a Mongo', () => {
  const at = () => '127.0.0.1:27999';

  async function holding(names: readonly string[]) {
    const mongod = scriptedMongod({ port: 27999 });
    const client = mongod.clientFor(`mongodb://${at()}/`);
    for (const name of names) await client.db(name).command({ create: 'things' });
    const listed = async (): Promise<string[]> => ((await client.db('admin').command({ listDatabases: 1, nameOnly: true })).databases as Array<{ name: string }>).map((one) => one.name).sort();
    return { mongod, listed };
  }

  const heard = () => { const said: string[] = []; return { said, progress: { line: (text: string) => { said.push(text); } } }; };

  it('drops only the databases the stamp begins, naming them, and closes the client it opened', async () => {
    const { mongod, listed } = await holding(['k1a-shop', 'k1a-blog', 'k2b-other']);
    const { said, progress } = heard();
    await mongoWipe(at, undefined, mongod.clientFor)({}, progress, { mark: 'k1a' });
    expect(said).toEqual(['dropped the databases stamped k1a: k1a-blog, k1a-shop']);
    expect(await listed()).toEqual(['admin', 'config', 'k2b-other', 'local']);
    expect(mongod.clients()).toEqual({ opened: 2, closed: 1 });
  });

  it('is gone once no database the stamp begins is left, naming those that are, and closes each client it opened', async () => {
    const { mongod } = await holding(['k1a-shop', 'k1a-blog', 'k2b-other']);
    const gone = mongoGone(at, undefined, mongod.clientFor);
    expect(await gone({}, { mark: 'k1a' })).toEqual({ done: false, why: 'still there: k1a-blog, k1a-shop' });
    await mongoWipe(at, undefined, mongod.clientFor)({}, heard().progress, { mark: 'k1a' });
    expect(await gone({}, { mark: 'k1a' })).toEqual({ done: true });
    expect(await gone({}, {})).toEqual({ done: false, why: 'still there: k2b-other' });
    expect(mongod.clients()).toEqual({ opened: 5, closed: 4 });
  });

  it('drops every database but Mongo\'s own when no stamp scopes it', async () => {
    const { mongod, listed } = await holding(['k1a-shop', 'koala']);
    const { said, progress } = heard();
    await mongoWipe(at, undefined, mongod.clientFor)({}, progress, {});
    expect(said).toEqual(['dropped every database but Mongo\'s own: k1a-shop, koala']);
    expect(await listed()).toEqual(['admin', 'config', 'local']);
  });

  it('says there was none to drop when the stamp begins none, signed in as the admin it is given', async () => {
    const { mongod, listed } = await holding(['k2b-other']);
    const { said, progress } = heard();
    await mongoWipe(at, async (ctx: { as: string }) => `${ctx.as}:secret@`, mongod.clientFor)({ as: 'root' }, progress, { mark: 'k9z' });
    expect(said).toEqual(['the databases stamped k9z: none to drop']);
    expect(await listed()).toEqual(['admin', 'config', 'k2b-other', 'local']);
    expect(mongod.uris.at(-1)).toBe('mongodb://root:secret@127.0.0.1:27999/?authSource=admin');
  });
});
