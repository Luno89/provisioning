import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'vitest';
import { mongoContract } from '../../testing/mongo-contract.js';
import { testMongoPlace } from '../../testing/mongo-place.js';
import { mongoClientFor } from './client.js';
import { mongoProcess } from './mongo.js';

const quiet = { line: () => undefined };
const removals: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const remove of removals.splice(0)) await remove();
});

mongoContract('mongod, the version production pins, run by Koala\'s own step', async ({ replSet }) => {
  const folder = await mkdtemp(join(tmpdir(), 'koala-mongo-contract-'));
  const place = await testMongoPlace(join(folder, 'mongo'));
  const mongod = mongoProcess(place, replSet === undefined ? { standalone: true } : { replSet });
  removals.push(async () => {
    await mongod.remove({}, quiet);
    await rm(folder, { recursive: true, force: true });
  });
  await mongod.start({}, quiet);
  return { port: Number(place.port), client: () => mongoClientFor(mongod.uri()) };
});
