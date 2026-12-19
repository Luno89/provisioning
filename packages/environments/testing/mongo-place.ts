import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { portToHandOn } from '@koala/engine-core/testing/ports';
import { pinnedBinary, type PinnedBinary } from '@koala/engine-core/testing/shared';
import type { MongoPlace } from '../src/mongo/mongo.js';

const PINS = join(import.meta.dirname, '..', '..', '..', 'dependencies.pins.json');

function pinnedMongo(): string {
  const pins = JSON.parse(readFileSync(PINS, 'utf8')) as { components: Array<{ kind?: string; name: string; version: string }> };
  const pin = pins.components.find((one) => one.kind === 'image' && one.name === 'mongo');
  if (!pin) throw new Error('dependencies.pins.json pins no mongo image, whose version the test Mongo runs');
  return pin.version;
}

export const pinnedMongod = (): PinnedBinary => pinnedBinary('mongod', pinnedMongo());

export async function testMongoPlace(dbPath: string): Promise<MongoPlace> {
  return { binary: pinnedMongod().path, dbPath, port: String(await portToHandOn()) };
}
