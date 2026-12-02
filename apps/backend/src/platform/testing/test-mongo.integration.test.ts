import { existsSync, readFileSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { removeSteps, runSteps, type Step, type ServiceContext } from '@koala/provision';
import { memoryReporter, stepFailureOf } from '@koala/provision/testing';
import { MongoClient } from 'mongodb';
import { clientOptionsFor } from '../lib/collection.js';
import { leaseMongo } from '../lib/mongo-lease.js';
import { mongoStep } from '../wiring/root-services.js';
import { TEST_MONGO_CACHE_GB, testMongo } from './test-mongo.js';

const ctx: ServiceContext = {};
const started: Step<ServiceContext>[] = [];
const folders: string[] = [];
afterEach(async () => {
  await removeSteps(started.splice(0), ctx, memoryReporter());
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

async function folder(): Promise<string> {
  const made = await mkdtemp(join(tmpdir(), 'koala-memory-mongo-'));
  folders.push(made);
  return made;
}

function stepFor(dbPath: string) {
  const mongo = testMongo(dbPath);
  const step = mongoStep(mongo, () => mongo.address());
  started.push(step);
  return { mongo, step };
}

async function expectWritablePrimary(uri: string): Promise<void> {
  const asked = await new MongoClient(uri, clientOptionsFor(uri)).connect();
  try {
    expect(await asked.db('admin').command({ hello: 1 })).toMatchObject({ setName: 'rs0', isWritablePrimary: true });
  } finally {
    await asked.close();
  }
}

describe('the test Mongo, a mongod of this run started by the step root\'s Mongo is', () => {
  it('starts as a writable primary in its folder, the step itself making it a replica set, and its removal stops it and takes the folder away', async () => {
    const dbPath = join(await folder(), 'mongo');
    const { mongo, step } = stepFor(dbPath);
    await runSteps([step], ctx, memoryReporter());
    await expectWritablePrimary(mongo.uri());
    const { client, release } = await leaseMongo(mongo.uri());
    await client.db('koala').collection('probe').insertOne({ written: true });
    await release();
    expect(existsSync(dbPath)).toBe(true);
    await removeSteps([step], ctx, memoryReporter());
    expect(existsSync(dbPath)).toBe(false);
  });

  it('keeps its cache to a quarter of a gigabyte, so many test runs fit on one computer beside each other', async () => {
    const { mongo, step } = stepFor(join(await folder(), 'mongo'));
    await runSteps([step], ctx, memoryReporter());
    await expectWritablePrimary(mongo.uri());
    const { client, release } = await leaseMongo(mongo.uri());
    const status = await client.db('admin').command({ serverStatus: 1 }) as { wiredTiger: { cache: Record<string, number> } };
    await release();
    expect(status.wiredTiger.cache['maximum bytes configured']).toBe(TEST_MONGO_CACHE_GB * 1024 ** 3);
  });

  it('runs the very Mongo version production pins, so a proof against it holds for production', async () => {
    const pins = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', '..', '..', '..', 'dependencies.pins.json'), 'utf8')) as { components: { kind: string; name: string; version: string; floating?: boolean }[] };
    const mongo = pins.components.find((component) => component.kind === 'image' && component.name === 'mongo');
    expect(mongo?.floating).not.toBe(true);
    const started = stepFor(join(await folder(), 'mongo'));
    await runSteps([started.step], ctx, memoryReporter());
    await expectWritablePrimary(started.mongo.uri());
    const { client, release } = await leaseMongo(started.mongo.uri());
    const info = await client.db('admin').command({ buildInfo: 1 }) as { version: string };
    await release();
    expect(info.version).toBe(mongo?.version);
  });

  it('fails at once when mongod cannot start, saying why and how much room the disk it writes to has', async () => {
    const dbPath = join(await folder(), 'read-only');
    await mkdir(dbPath);
    await chmod(dbPath, 0o500);
    const failure = await stepFailureOf(runSteps([stepFor(dbPath).step], ctx, memoryReporter()));
    expect(failure.stepId).toBe('mongo');
    expect(failure.why).toMatch(new RegExp(`^Mongo, as a replica set to answer: the test Mongo could not start: mongod exited with \\d+ .+ \\(disk where it writes: ${dbPath}, [0-9.]+ [KMGT]?B free\\)( \\(.+\\))?$`, 's'));
  });

  it('says when mongod ends while the run still needs it, with why and the room left', async () => {
    const dbPath = join(await folder(), 'mongo');
    const { mongo, step } = stepFor(dbPath);
    await runSteps([step], ctx, memoryReporter());
    const ended = new Promise<string>((done) => { mongo.onEnded(done); });
    process.kill(mongo.pid(), 'SIGKILL');
    expect(await ended).toMatch(new RegExp(`^the test Mongo ended while the run needed it: mongod was killed by SIGKILL .*\\(disk where it writes: ${dbPath}, [0-9.]+ [KMGT]?B free\\)$`, 's'));
  });
});
