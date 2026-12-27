import { describe, expect, it } from 'vitest';
import { K3S_IN_RAM } from '@koala/environments/testing';
import { CONTROL_PLANE_COPY_MIB, NO_PRIVATE_CLUSTER, PRIVATE_CLUSTERS, privateCluster, privateClustersOf, privateClusterValues } from './private-cluster.js';

describe('a test file\'s private cluster', () => {
  it('is made by its layer before its tests, never in a hook, so a file whose cluster the layer did not make is refused, naming it', async () => {
    await expect(privateCluster('/repo/src/activities/chart-crds.container.test.ts')).rejects.toThrow(NO_PRIVATE_CLUSTER('chart-crds'));
  });

  it('is made only for the files of the layer that runs, each under the names it asks for', () => {
    expect(privateClustersOf(['/repo/src/activities/cluster-monitoring-secret-first.container.test.ts', '/repo/src/accounts/auth.integration.test.ts', '/repo/src/infrastructure/services/AppExposureService.integration.test.ts']))
      .toEqual(['cluster-monitoring-secret-first', 'cluster-monitoring-secret-first-koala', 'appexposureservice']);
  });

  it('gives the step that copies its control plane\'s programs memory for the whole copy, which a k3s kept in RAM charges to that step', () => {
    const { controlPlane } = privateClusterValues('10.0.0.1', 'chart-crds');
    expect(Number(/^(\d+)Mi$/.exec(controlPlane.distro.k8s.resources.limits.memory)?.[1])).toBeGreaterThan(CONTROL_PLANE_COPY_MIB);
  });

  it('has room in the run\'s k3s for every private cluster\'s copy at once, and for the disk each asks its node for, short of where the node says it is out of disk', () => {
    const room = K3S_IN_RAM.find(({ path }) => path === '/var/lib/kubelet')!.bytes * 0.9;
    const clusters = Object.values(PRIVATE_CLUSTERS).flat().length;
    const asked = Number(/^(\d+)Mi$/.exec(privateClusterValues('10.0.0.1', 'chart-crds').controlPlane.statefulSet.resources.requests['ephemeral-storage'])?.[1]);
    expect(asked).toBeGreaterThanOrEqual(CONTROL_PLANE_COPY_MIB);
    expect(clusters * asked * 1024 ** 2).toBeLessThan(room);
  });
});
