import { afterAll } from 'vitest';
import { asSetup } from '@koala/provision/testing/setup-failed';
import { testDatabaseStamp } from './src/platform/lib/test-database.js';
import { wipeLayerTemporal } from './src/workflows/testing/temporal-test-env.js';

const stamp = testDatabaseStamp();

afterAll(() => asSetup(() => wipeLayerTemporal(stamp)));
