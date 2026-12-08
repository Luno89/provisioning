import { afterAll, inject } from 'vitest';
import { wipeSteps } from '@koala/provision';
import { memoryReporter } from '@koala/provision/testing';
import { closeTestDatabases, testDatabaseStamp } from './src/platform/lib/test-database.js';
import { mongoProcess, mongoProcessStep } from './src/platform/wiring/mongo.js';

const stamp = testDatabaseStamp();
process.env.MONGO_URI = `${inject('mongoUri')}${stamp}`;

afterAll(async () => {
  try {
    await closeTestDatabases();
  } finally {
    await wipeSteps([mongoProcessStep(mongoProcess(inject('mongoPlace')))], {}, memoryReporter(), { mark: stamp });
  }
}, 0);
