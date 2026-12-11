import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll } from 'vitest';
import { removeSteps, runSteps } from '@koala/provision';
import { memoryReporter } from '@koala/provision/testing';
import { mongoProcess, mongoProcessStep, type MongoProcess, type MongoProcessStep } from '@koala/environments/mongo';
import { testMongoPlace } from '@koala/environments/testing';

export interface MongoThatStops {
  uri(): string;
  started(): Promise<void>;
  stopped(): Promise<void>;
}

export function mongoThatStops(prefix: string): MongoThatStops {
  let folder: string | undefined;
  let mongo: MongoProcess | undefined;
  let step: MongoProcessStep<object> | undefined;
  const made = (): { mongo: MongoProcess; step: MongoProcessStep<object> } => {
    if (!mongo || !step) throw new Error('the Mongo of this file is made before its tests run');
    return { mongo, step };
  };
  const started = (): Promise<void> => runSteps([made().step], {}, memoryReporter());

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), prefix));
    mongo = mongoProcess(await testMongoPlace(join(folder, 'mongo')));
    step = mongoProcessStep(mongo);
    await started();
  });

  afterAll(async () => {
    if (step) await removeSteps([step], {}, memoryReporter());
    if (folder) await rm(folder, { recursive: true, force: true });
  });

  return {
    uri: () => made().mongo.uri(),
    started,
    stopped: () => made().mongo.stop({}, { line: () => undefined }),
  };
}
