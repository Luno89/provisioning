import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';
import { recordOf, runStamp, type WorldContext } from '@koala/environments';
import { mongo as mongoDependency, mongoProcess, mongoProcessStep, type MongoPlace } from '@koala/environments/mongo';
import { applyWorld, testMongoPlace } from '@koala/environments/testing';
import { namedSetup } from '@koala/environments/testing';

declare module 'vitest' {
  export interface ProvidedContext {
    mongoUri: string;
    mongoPlace: MongoPlace;
    runStamp: string;
  }
}

export default namedSetup('Mongo, the layer\'s own', async (project: TestProject): Promise<() => Promise<void>> => {
  const place = await testMongoPlace(join(tmpdir(), `mongo-${project.name}`));
  const mongo = mongoProcess(place);
  const remove = await applyWorld([{ record: recordOf(mongoDependency, place), step: mongoProcessStep<WorldContext>(mongo) }]);
  mongo.onEnded((why) => {
    process.stderr.write(`\n${why}\nThe run ends here, since every test after this would wait on it.\n`);
    void remove().finally(() => process.exit(1));
  });
  project.provide('mongoUri', mongo.uri());
  project.provide('mongoPlace', place);
  project.provide('runStamp', runStamp(process.env));
  return remove;
});
