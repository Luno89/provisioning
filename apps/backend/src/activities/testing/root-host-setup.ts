import { inject } from 'vitest';
import { hostWorkerSettingsFrom } from '../../platform/index.js';
import { testAppSigningKey, testIdentityKey, testKeyEnv } from '../../platform/testing/keys.js';
import { testDatabaseAt } from '../../platform/lib/test-database.js';
import { testDataDir } from '../../platform/testing/data-dir.js';
import { dependencyStatesFor } from '../../platform/wiring/dependencies.js';
import { giveHostActivities, hostClusterAccess } from '../host-settings.js';

export async function setupRootHostActivities(keyTag: string) {
  const at = await testDatabaseAt();
  const settings = hostWorkerSettingsFrom({
    NODE_ENV: 'development',
    ...testKeyEnv(keyTag),
    ROLE: 'root',
    ROOT_IDENTITY_KEY: testIdentityKey(),
    ROOT_APP_SIGNING_KEY: testAppSigningKey(),
    MONGO_URI: at.uri.replace(/\/[^/?]*(\?|$)/, `/${at.dbName}$1`),
    TEMPORAL_CONNECTION_ADDRESS: inject('temporalTlsAddress'),
    TEMPORAL_NAMESPACE: 'default',
    TEMPORAL_TLS_CA: inject('temporalCa'),
    DATA_DIR: testDataDir(),
    HEALTH_PORT: '0',
    TEMPORAL_METRICS_PORT: '0',
    PUBLIC_URL: 'https://app.root.test',
    INSTANCE_IMAGE_TAG: 'v1',
  });
  giveHostActivities(settings, hostClusterAccess(settings), dependencyStatesFor(settings));
  return at.db;
}
