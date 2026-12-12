import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { localCommands, runSteps, type ServiceContext } from '@koala/provision';
import { memoryReporter, stepFailureOf } from '@koala/provision/testing';
import { MongoClient } from 'mongodb';
import { dependencyContract } from '../../testing/dependency-contract.js';
import { scratch } from '../../testing/scratch.js';
import { portToHandOn } from '@koala/engine-core/testing/ports';
import { sharedTmp } from '@koala/engine-core/testing/shared';
import { testMongoPlace } from '../../testing/mongo-place.js';
import { RUN_VARIABLE, runOfEnv, statOf } from '../run.js';
import { strayActions } from '../../testing/leftovers.js';
import { mongoClientFor } from './client.js';
import { mongo, MONGO_OWN_DATABASES, MONGO_PROCESS_CACHE_GB, mongodRuns, mongoHolderOf, mongoProcess, mongoProcessStep, type MongoPlace } from './mongo.js';

const ctx: ServiceContext = {};
const { started, folder } = scratch('koala-mongo-', ctx);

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

const uriOf = (place: MongoPlace): string => `mongodb://127.0.0.1:${place.port}/`;

dependencyContract(mongo, {
  ctx: { commands: localCommands(process.env) },
  place: async (lives) => testMongoPlace(join(await folder(lives), 'mongo')),
  own: MONGO_OWN_DATABASES,
  stamped: { mark: 'k0000aaaa', names: ['k0000aaaa_one', 'k0000aaaa_two', 'k1111bbbb_other', 'koala'] },
  emptyMarkRefused: 'a wipe scoped by an empty stamp would drop every database; name the stamp, or no scope to wipe everything',
  write: (place, names) => written(uriOf(place), names),
  names: (place) => databases(uriOf(place)),
  usable: async (place) => {
    await written(uriOf(place), ['after']);
    await expectWritablePrimary(uriOf(place));
  },
  pid: (place) => mongoHolderOf(place),
  ports: (place) => [Number(place.port)],
  left: (place) => existsSync(place.dbPath),
});

const ANOTHER_CHECKOUT = sharedTmp();

describe('Mongo run as a process for a test layer, by the step root\'s Mongo is', () => {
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
    const place = { binary: script, dbPath, port: String(await portToHandOn()) };
    const left = spawn(script, ['--port', place.port, '--dbpath', dbPath, '--replSet', 'rs0'], { stdio: 'ignore' });
    left.once('error', () => undefined);
    expect(existsSync(join(dbPath, 'mongod.lock'))).toBe(false);
    const lines: string[] = [];
    await mongo.step(place).remove({ commands: localCommands(process.env) }, { line: (text) => lines.push(text) });
    const stopped = await mongodRuns(left.pid!);
    if (!stopped) left.kill('SIGKILL');
    expect(stopped).toBe(false);
    expect(existsSync(dbPath)).toBe(false);
    expect(lines[0]).toBe(`stopped mongod ${left.pid}, which held ${dbPath}`);
  });

  const holderFor = async (dbPath: string, run: string | undefined) => {
    await mkdir(dbPath, { recursive: true });
    const script = join(await folder(), 'holder-of-a-run');
    await writeFile(script, '#!/bin/sh\nwhile :; do sleep 1; done\n');
    await chmod(script, 0o755);
    const place = { binary: script, dbPath, port: String(await portToHandOn()) };
    const { [RUN_VARIABLE]: _own, ...outside } = process.env;
    const held = spawn(script, ['--port', place.port, '--dbpath', dbPath, '--replSet', 'rs0'], { stdio: 'ignore', env: run === undefined ? outside : { ...outside, [RUN_VARIABLE]: run } });
    held.once('error', () => undefined);
    return { place, held };
  };

  const removedStopping = async ({ place, held }: Awaited<ReturnType<typeof holderFor>>) => {
    const lines: string[] = [];
    await mongo.step(place).remove({ commands: localCommands(process.env) }, { line: (text) => lines.push(text) });
    const stopped = await mongodRuns(held.pid!);
    if (!stopped) held.kill('SIGKILL');
    expect(stopped).toBe(false);
    expect(lines[0]).toBe(`stopped mongod ${held.pid}, which held ${place.dbPath}`);
  };

  it('never signals a mongod holding its folder for another test run that is live, and says whose it is', async () => {
    const init = await statOf(1);
    const { place, held } = await holderFor(join(await folder(), 'mongo'), `1:${init!.started}:${ANOTHER_CHECKOUT}`);
    try {
      await expect(mongo.step(place).remove({ commands: localCommands(process.env) }, { line: () => undefined })).rejects.toThrow(`mongod ${held.pid} holds ${place.dbPath} for test run 1, which is live, so it is not this run's to stop`);
      expect(await mongodRuns(held.pid!)).toBe(true);
    } finally {
      held.kill('SIGKILL');
    }
  });

  it('holds its folders for another checkout that exists, so another run\'s sweep never takes its holders for a gone checkout\'s', async () => {
    const init = await statOf(1);
    for (const run of [`1:${init!.started}:${ANOTHER_CHECKOUT}`, `${2 ** 22 + 1}:1:${ANOTHER_CHECKOUT}`]) {
      const { held } = await holderFor(join(await folder(), 'mongo'), run);
      try {
        await once(held, 'spawn');
        const strays = await strayActions(runOfEnv(process.env, sharedTmp()), {}, { commands: localCommands(process.env) });
        expect(strays.map((stray) => stray.id)).not.toContain(`stray-process-${held.pid}`);
      } finally {
        held.kill('SIGKILL');
      }
    }
  });

  it('stops a mongod holding its folder for a test run that is gone', async () => {
    await removedStopping(await holderFor(join(await folder(), 'mongo'), `${2 ** 22 + 1}:1:${ANOTHER_CHECKOUT}`));
  });

  it('stops a mongod that carries no run when the folder it holds is a gone run\'s', async () => {
    const goneRun = join(await folder(), String(2 ** 22 + 3));
    await mkdir(goneRun);
    await writeFile(join(goneRun, '.run'), JSON.stringify({ pid: 2 ** 22 + 3, started: '1' }));
    await removedStopping(await holderFor(join(goneRun, 'mongo'), undefined));
  });

  it('names a mongod that carries no run and holds a folder of no run, and how to stop it, signalling nothing', async () => {
    const { place, held } = await holderFor(join(await mkdtemp(join(sharedTmp(), 'koala-no-run-')), 'mongo'), undefined);
    try {
      await expect(mongo.step(place).remove({ commands: localCommands(process.env) }, { line: () => undefined })).rejects.toThrow(`mongod ${held.pid} holds ${place.dbPath}, and whose it is cannot be told: it carries no test run and ${place.dbPath} is in no run's folder. Stop it with kill ${held.pid} if it is a test's; the next sweep then removes the rest`);
      expect(await mongodRuns(held.pid!)).toBe(true);
    } finally {
      held.kill('SIGKILL');
      await rm(dirname(place.dbPath), { recursive: true, force: true });
    }
  });

  it('waits for a holder to end through util-linux waitpid, and refuses naming it when it is not installed', async () => {
    const { place, held } = await holderFor(join(await folder(), 'mongo'), `${2 ** 22 + 5}:1:${ANOTHER_CHECKOUT}`);
    const bin = join(await folder(), 'bin');
    await mkdir(bin);
    const path = process.env.PATH;
    process.env.PATH = bin;
    try {
      await expect(mongo.step(place).remove({ commands: localCommands(process.env) }, { line: () => undefined })).rejects.toThrow(`waitpid is not installed (util-linux gives it), so the end of mongod ${held.pid}, which held ${place.dbPath}, cannot be waited for`);
    } finally {
      process.env.PATH = path;
      held.kill('SIGKILL');
    }
  });

  it('leaves a process alone that runs in another folder or on another port, though it is the same program', async () => {
    const dbPath = join(await folder(), 'mongo');
    await mkdir(dbPath);
    const script = join(await folder(), 'holder-elsewhere');
    await writeFile(script, '#!/bin/sh\nwhile :; do sleep 1; done\n');
    await chmod(script, 0o755);
    const other = spawn(script, ['--port', String(await portToHandOn()), '--dbpath', join(await folder(), 'other'), '--replSet', 'rs0'], { stdio: 'ignore' });
    try {
      await mongo.step({ binary: script, dbPath, port: String(await portToHandOn()) }).remove({ commands: localCommands(process.env) }, { line: () => undefined });
      expect(other.exitCode).toBeNull();
      expect(other.signalCode).toBeNull();
    } finally {
      other.kill('SIGKILL');
    }
  });

});
