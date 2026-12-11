import { existsSync } from 'node:fs';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fakeCommands } from '@koala/provision/testing';
import { scratch } from '../../testing/scratch.js';
import type { WorldContext } from '../registry.js';
import { mongo, mongoHolderOf, mongoPlaceOf, mongoProcess, type MongoPlace } from './mongo.js';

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
