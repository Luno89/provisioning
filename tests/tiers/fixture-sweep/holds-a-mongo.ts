import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { localCommands, runSteps } from '@koala/provision';
import { memoryReporter } from '@koala/provision/testing';
import { recordOf, runEnv, runFolder, runFolderStep, thisProcessRun } from '@koala/environments';
import { mongo, mongoHolderOf } from '@koala/environments/mongo';
import { applyWorld, testMongoPlace } from '@koala/environments/testing';
import { RUNS_CHECKOUT } from '../own-run.js';

async function holdsAMongo(): Promise<void> {
  const [root = '', disk = '', said = ''] = process.argv.slice(2);
  const run = thisProcessRun(root, RUNS_CHECKOUT);
  const onDisk = { ...run, root: disk };
  await runSteps([runFolderStep(run, 'run-folder', runFolder(onDisk)), runFolderStep(onDisk, 'run-disk-folder')], { commands: localCommands(process.env) }, memoryReporter());
  Object.assign(process.env, runEnv(run));
  const place = await testMongoPlace(join(runFolder(run), 'mongo'));
  await applyWorld([{ record: recordOf(mongo, place) }], process.env, disk, () => undefined);
  await writeFile(said, `${JSON.stringify({ owner: process.pid, mongod: await mongoHolderOf(place), dbPath: place.dbPath, folder: runFolder(onDisk) })}\n`);
}

holdsAMongo().catch((err: unknown) => {
  console.error(err);
  process.exit(2);
});
