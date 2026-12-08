import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { localCommands, removeSteps, runSteps, wipeSteps, type ServiceContext, type Step } from '@koala/provision';
import { memoryReporter, stepFailureOf } from '@koala/provision/testing';
import type { WorldContext } from '../registry.js';
import { MongoClient } from 'mongodb';
import { testMongoPlace } from '../../testing/mongo-place.js';
import { mongoClientFor } from './client.js';
import { MONGO_PROCESS_CACHE_GB, mongodRuns, mongoDescription, mongoProcess, mongoProcessStep } from './mongo.js';

const ctx: ServiceContext = {};
const started: Step<ServiceContext>[] = [];
const folders: string[] = [];
afterEach(async () => {
  await removeSteps(started.splice(0), ctx, memoryReporter());
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

async function folder(): Promise<string> {
  const made = await mkdtemp(join(tmpdir(), 'koala-mongo-'));
  folders.push(made);
  return made;
}

async function stepFor(dbPath: string) {
  const place = await testMongoPlace(dbPath);
  const mongo = mongoProcess(place);
  const step = mongoProcessStep(mongo);
  started.push(step);
  return { place, mongo, step };
}

async function expectWritablePrimary(uri: string): Promise<void> {
  await asked(uri, async (client) => expect(await client.db('admin').command({ hello: 1 })).toMatchObject({ setName: 'rs0', isWritablePrimary: true }));
}

async function asked<T>(uri: string, ask: (client: MongoClient) => Promise<T>): Promise<T> {
  const client = await mongoClientFor(uri).connect();
  try {
    return await ask(client);
  } finally {
    await client.close();
  }
}

const databases = (uri: string): Promise<string[]> => asked(uri, async (client) => (await client.db('admin').admin().listDatabases({ nameOnly: true })).databases.map((one) => one.name).sort());

const written = (uri: string, names: readonly string[]): Promise<void> => asked(uri, async (client) => {
  for (const name of names) await client.db(name).collection('probe').insertOne({ written: true });
});

describe('Mongo run as a process for a test layer, by the step root\'s Mongo is', () => {
  it('starts as a writable primary in its folder, the step itself making it a replica set, and its removal stops it and takes the folder away', async () => {
    const dbPath = join(await folder(), 'mongo');
    const { mongo, step } = await stepFor(dbPath);
    await runSteps([step], ctx, memoryReporter());
    await expectWritablePrimary(mongo.uri());
    await written(mongo.uri(), ['koala']);
    expect(existsSync(dbPath)).toBe(true);
    await removeSteps([step], ctx, memoryReporter());
    expect(existsSync(dbPath)).toBe(false);
  });

  it('keeps its cache to a quarter of a gigabyte, so many test runs fit on one computer beside each other', async () => {
    const { mongo, step } = await stepFor(join(await folder(), 'mongo'));
    await runSteps([step], ctx, memoryReporter());
    await expectWritablePrimary(mongo.uri());
    const status = await asked(mongo.uri(), (client) => client.db('admin').command({ serverStatus: 1 })) as { wiredTiger: { cache: Record<string, number> } };
    expect(status.wiredTiger.cache['maximum bytes configured']).toBe(MONGO_PROCESS_CACHE_GB * 1024 ** 3);
  });

  it('runs the very Mongo version production pins, so a proof against it holds for production', async () => {
    const pins = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', '..', '..', 'dependencies.pins.json'), 'utf8')) as { components: { kind: string; name: string; version: string; floating?: boolean }[] };
    const mongo = pins.components.find((component) => component.kind === 'image' && component.name === 'mongo');
    expect(mongo?.floating).not.toBe(true);
    const started = await stepFor(join(await folder(), 'mongo'));
    await runSteps([started.step], ctx, memoryReporter());
    await expectWritablePrimary(started.mongo.uri());
    const info = await asked(started.mongo.uri(), (client) => client.db('admin').command({ buildInfo: 1 })) as { version: string };
    expect(info.version).toBe(mongo?.version);
  });

  it('fails at once when mongod cannot start, saying why and how much room the disk it writes to has', async () => {
    const dbPath = join(await folder(), 'read-only');
    await mkdir(dbPath);
    await chmod(dbPath, 0o500);
    const failure = await stepFailureOf(runSteps([(await stepFor(dbPath)).step], ctx, memoryReporter()));
    expect(failure.stepId).toBe('mongo');
    expect(failure.why).toMatch(new RegExp(`^Mongo, as a replica set to answer: the test Mongo could not start: mongod exited with \\d+ .+ \\(disk where it writes: ${dbPath}, [0-9.]+ [KMGT]?B free\\)( \\(.+\\))?$`, 's'));
  });

  it('says when mongod ends while the run still needs it, with why and the room left', async () => {
    const dbPath = join(await folder(), 'mongo');
    const { mongo, step } = await stepFor(dbPath);
    await runSteps([step], ctx, memoryReporter());
    const ended = new Promise<string>((done) => { mongo.onEnded(done); });
    process.kill(mongo.pid(), 'SIGKILL');
    expect(await ended).toMatch(new RegExp(`^the test Mongo ended while the run needed it: mongod was killed by SIGKILL .*\\(disk where it writes: ${dbPath}, [0-9.]+ [KMGT]?B free\\)$`, 's'));
  });

  it('is wiped of one run\'s databases alone when the wipe names that run\'s stamp, and of every database but Mongo\'s own when it names none, staying up for the next', async () => {
    const { mongo, step } = await stepFor(join(await folder(), 'mongo'));
    await runSteps([step], ctx, memoryReporter());
    await written(mongo.uri(), ['k0000aaaa_one', 'k0000aaaa_two', 'k1111bbbb_other', 'koala']);
    await wipeSteps([step], ctx, memoryReporter(), { mark: 'k0000aaaa' });
    expect(await databases(mongo.uri())).toEqual(['admin', 'config', 'k1111bbbb_other', 'koala', 'local']);
    await wipeSteps([step], ctx, memoryReporter(), {});
    expect(await databases(mongo.uri())).toEqual(['admin', 'config', 'local']);
    await written(mongo.uri(), ['after']);
    await expectWritablePrimary(mongo.uri());
  });

  it('refuses a wipe scoped by an empty stamp, which would take every database, and drops nothing', async () => {
    const { mongo, step } = await stepFor(join(await folder(), 'mongo'));
    await runSteps([step], ctx, memoryReporter());
    await written(mongo.uri(), ['k0000aaaa_kept']);
    await expect(wipeSteps([step], ctx, memoryReporter(), { mark: '' })).rejects.toThrow('a wipe scoped by an empty stamp would drop every database; name the stamp, or no scope to wipe everything');
    expect(await databases(mongo.uri())).toContain('k0000aaaa_kept');
  });

  it('stops keeping its data and its replica set, and the step starts it again on them', async () => {
    const { mongo, step } = await stepFor(join(await folder(), 'mongo'));
    await runSteps([step], ctx, memoryReporter());
    await written(mongo.uri(), ['kept']);
    const pid = mongo.pid();
    await mongo.stop(ctx, { line: () => undefined });
    expect(await mongodRuns(pid)).toBe(false);
    await runSteps([step], ctx, memoryReporter());
    await expectWritablePrimary(mongo.uri());
    expect(await databases(mongo.uri())).toContain('kept');
  });

  it('says nothing was running when it is stopped before anything started it, and removes nothing', async () => {
    const dbPath = join(await folder(), 'mongo');
    const place = await testMongoPlace(dbPath);
    await mkdir(dbPath);
    const lines: string[] = [];
    await mongoProcess(place).stop(ctx, { line: (text) => lines.push(text) });
    expect(lines).toEqual([`no test Mongo was running for ${dbPath}, its data kept`]);
    expect(existsSync(dbPath)).toBe(true);
  });

  it('stops the mongod a gone run left holding its folder when it is stopped by another process object, keeping the data', async () => {
    const { place, mongo, step } = await stepFor(join(await folder(), 'mongo'));
    await runSteps([step], ctx, memoryReporter());
    await written(mongo.uri(), ['kept']);
    const pid = mongo.pid();
    const lines: string[] = [];
    await mongoProcess(place).stop(ctx, { line: (text) => lines.push(text) });
    expect(await mongodRuns(pid)).toBe(false);
    expect(lines).toEqual([`stopped mongod ${pid}, which held ${place.dbPath}`, `stopped the test Mongo, its data kept in ${place.dbPath}`]);
    expect(existsSync(place.dbPath)).toBe(true);
  });

  it('says nothing was running when it is stopped a second time, not that it stopped again', async () => {
    const { mongo, step } = await stepFor(join(await folder(), 'mongo'));
    await runSteps([step], ctx, memoryReporter());
    const first: string[] = [];
    const second: string[] = [];
    await mongo.stop(ctx, { line: (text) => first.push(text) });
    await mongo.stop(ctx, { line: (text) => second.push(text) });
    expect(first).toEqual([`stopped the test Mongo, its data kept in ${mongo.place.dbPath}`]);
    expect(second).toEqual([`no test Mongo was running for ${mongo.place.dbPath}, its data kept`]);
  });

  it('finds and stops the mongod a gone run left before it wrote its lock, by the folder and port it was started for, and removes the folder', async () => {
    const dbPath = join(await folder(), 'mongo');
    await mkdir(dbPath);
    const script = join(await folder(), 'holder-before-its-lock');
    await writeFile(script, '#!/bin/sh\nwhile :; do sleep 1; done\n');
    await chmod(script, 0o755);
    const place = { binary: script, dbPath, port: '45678' };
    const left = spawn(script, ['--port', place.port, '--dbpath', dbPath, '--replSet', 'rs0'], { stdio: 'ignore' });
    left.once('error', () => undefined);
    expect(existsSync(join(dbPath, 'mongod.lock'))).toBe(false);
    const lines: string[] = [];
    await mongoDescription<WorldContext>(place).remove({ commands: localCommands(process.env) }, { line: (text) => lines.push(text) });
    const stopped = await mongodRuns(left.pid!);
    if (!stopped) left.kill('SIGKILL');
    expect(stopped).toBe(false);
    expect(existsSync(dbPath)).toBe(false);
    expect(lines[0]).toBe(`stopped mongod ${left.pid}, which held ${dbPath}`);
  });

  it('leaves a process alone that runs in another folder or on another port, though it is the same program', async () => {
    const dbPath = join(await folder(), 'mongo');
    await mkdir(dbPath);
    const script = join(await folder(), 'holder-elsewhere');
    await writeFile(script, '#!/bin/sh\nwhile :; do sleep 1; done\n');
    await chmod(script, 0o755);
    const other = spawn(script, ['--port', '45679', '--dbpath', join(await folder(), 'other'), '--replSet', 'rs0'], { stdio: 'ignore' });
    try {
      await mongoDescription<WorldContext>({ binary: script, dbPath, port: '45678' }).remove({ commands: localCommands(process.env) }, { line: () => undefined });
      expect(other.exitCode).toBeNull();
      expect(other.signalCode).toBeNull();
    } finally {
      other.kill('SIGKILL');
    }
  });

  it('is removed without fault when nothing of it is there, and by its description alone, as a later run removes what a killed one left: its mongod stopped and its folder gone', async () => {
    const commands: WorldContext = { commands: localCommands(process.env) };
    const describedAs = mongoDescription<WorldContext>;
    const absent = await testMongoPlace(join(await folder(), 'never-started'));
    await describedAs(absent).remove(commands, { line: () => undefined });
    expect(existsSync(absent.dbPath)).toBe(false);
    const dbPath = join(await folder(), 'left');
    const { place, mongo, step } = await stepFor(dbPath);
    await runSteps([step], ctx, memoryReporter());
    const pid = mongo.pid();
    await describedAs(place).remove(commands, { line: () => undefined });
    expect(await mongodRuns(pid)).toBe(false);
    expect(existsSync(dbPath)).toBe(false);
  });
});
