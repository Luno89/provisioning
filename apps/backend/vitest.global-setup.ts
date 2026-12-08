import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';
import { applyWorld, runStamp, type WorldContext } from '@koala/provision/testing';
import { testMongoPlace } from './src/platform/testing/test-mongo.js';
import { MONGO_DESCRIPTION, mongoProcess, mongoProcessStep, type MongoPlace } from './src/platform/wiring/mongo.js';

declare module 'vitest' {
  export interface ProvidedContext {
    mongoUri: string;
    mongoPlace: MongoPlace;
    runStamp: string;
  }
}

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const place = await testMongoPlace(join(tmpdir(), 'mongo'));
  const mongo = mongoProcess(place);
  const remove = await applyWorld([{ record: { description: MONGO_DESCRIPTION, place }, step: mongoProcessStep<WorldContext>(mongo) }]);
  mongo.onEnded((why) => {
    process.stderr.write(`\n${why}\nThe run ends here, since every test after this would wait on it.\n`);
    void remove().finally(() => process.exit(1));
  });
  project.provide('mongoUri', mongo.uri());
  project.provide('mongoPlace', place);
  project.provide('runStamp', runStamp(process.env));
  return remove;
}
