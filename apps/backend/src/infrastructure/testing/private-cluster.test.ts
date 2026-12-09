import { describe, expect, it } from 'vitest';
import { NO_PRIVATE_CLUSTER, privateCluster, privateClustersOf } from './private-cluster.js';

describe('a test file\'s private cluster', () => {
  it('is made by its layer before its tests, never in a hook, so a file whose cluster the layer did not make is refused, naming it', async () => {
    await expect(privateCluster('/repo/src/activities/chart-crds.container.test.ts')).rejects.toThrow(NO_PRIVATE_CLUSTER('chart-crds'));
  });

  it('is made only for the files of the layer that runs, each under the names it asks for', () => {
    expect(privateClustersOf(['/repo/src/activities/cluster-monitoring-secret-first.container.test.ts', '/repo/src/accounts/auth.integration.test.ts', '/repo/src/infrastructure/services/AppExposureService.integration.test.ts']))
      .toEqual(['cluster-monitoring-secret-first', 'cluster-monitoring-secret-first-koala', 'appexposureservice']);
  });
});
