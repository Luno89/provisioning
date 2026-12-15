import { ApplicationFailure } from '@temporalio/common';
import type { ProvisionTarget } from '@koala/engine-core/koala-install';
import type { MachineOfCluster, Reach } from '../infrastructure/index.js';

export interface SetupOf {
  name: string;
  clusterId: string;
  clusterName: string;
  machine?: MachineOfCluster | undefined;
}

export function setupTarget(of: SetupOf, reach: Reach): ProvisionTarget {
  if (reach.kind === 'koala') return { kind: 'koala', clusterId: reach.clusterId };
  if (reach.kind === 'machine' && of.machine) return { kind: 'machine', clusterId: of.clusterId, machine: of.clusterName, deviceId: of.machine.deviceId };
  throw ApplicationFailure.nonRetryable(`${of.name} goes on ${of.clusterName}, which Koala does not set up, and no app goes on a cluster Koala has not set up`, 'NoSetup');
}
