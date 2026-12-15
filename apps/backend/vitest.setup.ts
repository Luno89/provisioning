import { afterAll, inject } from 'vitest';
import { wipeSteps } from '@koala/provision';
import { memoryReporter } from '@koala/provision/testing';
import { asSetup } from '@koala/provision/testing/setup-failed';
import { closeTestDatabases, testDatabaseStamp } from './src/platform/lib/test-database.js';
import { mongoProcess, mongoProcessStep } from '@koala/environments/mongo';

const stamp = testDatabaseStamp();
process.env.MONGO_URI = `${inject('mongoUri')}${stamp}`;

afterAll(async () => {
  try {
    await closeTestDatabases();
  } finally {
    await asSetup(() => wipeSteps([mongoProcessStep(mongoProcess(inject('mongoPlace')))], {}, memoryReporter(), { mark: stamp }));
  }
});
