import { afterAll } from 'vitest';
import { testDatabaseStamp } from './src/platform/lib/test-database.js';
import { wipeLayerTemporal } from './src/workflows/testing/temporal-test-env.js';

const stamp = testDatabaseStamp();

afterAll(async () => {
  await wipeLayerTemporal(stamp);
}, 0);
