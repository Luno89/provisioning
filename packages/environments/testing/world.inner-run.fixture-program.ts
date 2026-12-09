import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mongo as mongoDependency, mongoProcess, mongoProcessStep } from '../src/mongo/index.js';
import { recordOf, type WorldContext } from '../src/index.js';
import { testMongoPlace } from './mongo-place.js';
import { applyWorld, startWorld } from './world-setup.js';

const [disk = ''] = process.argv.slice(2);
const removeWorld = await startWorld({ sweep: false, disk });
const place = await testMongoPlace(join(tmpdir(), 'mongo'));
const removeMongo = await applyWorld([{ record: recordOf(mongoDependency, place), step: mongoProcessStep<WorldContext>(mongoProcess(place)) }], process.env, disk);
process.stdout.write(`${place.dbPath}\n`);
await removeMongo();
await removeWorld();
