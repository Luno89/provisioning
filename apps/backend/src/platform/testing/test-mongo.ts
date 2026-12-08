import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MongoBinary } from 'mongodb-memory-server';
import { portToHandOn } from '@koala/engine-core/testing/ports';
import type { MongoPlace } from '../wiring/mongo.js';

const PINS = join(import.meta.dirname, '..', '..', '..', '..', '..', 'dependencies.pins.json');

function pinnedMongo(): string {
  const pins = JSON.parse(readFileSync(PINS, 'utf8')) as { components: Array<{ kind?: string; name: string; version: string }> };
  const pin = pins.components.find((one) => one.kind === 'image' && one.name === 'mongo');
  if (!pin) throw new Error('dependencies.pins.json pins no mongo image, whose version the test Mongo runs');
  return pin.version;
}

export async function testMongoPlace(dbPath: string): Promise<MongoPlace> {
  return { binary: await MongoBinary.getPath({ version: pinnedMongo() }), dbPath, port: String(await portToHandOn()) };
}
