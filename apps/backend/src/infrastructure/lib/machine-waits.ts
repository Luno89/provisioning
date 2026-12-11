import type { ClusterMetadata, DeploymentMetadata } from '../../platform/index.js';
import type { MachineWait } from '@koala/engine-core/koala-install';
import type { ProvisioningRecord } from './provisioning.js';

export type { MachineWait };

export const machinesOffline = (clusters: readonly Pick<ClusterMetadata, 'id' | 'name' | 'provider' | 'status'>[]): ReadonlyMap<string, string> =>
  new Map(clusters.filter((cluster) => cluster.provider === 'machine' && cluster.status === 'offline').map((cluster) => [cluster.id, cluster.name]));

const UNDER_WAY: readonly DeploymentMetadata['status'][] = ['deploying', 'destroying'];

export function appWaitsFor(app: Pick<DeploymentMetadata, 'clusterId' | 'status'>, offline: ReadonlyMap<string, string>): MachineWait | undefined {
  const machine = offline.get(app.clusterId);
  return machine && UNDER_WAY.includes(app.status) ? { machine } : undefined;
}

export function setupWaitsFor(setup: Pick<ProvisioningRecord, 'state' | 'target'>, offline: ReadonlyMap<string, string>): MachineWait | undefined {
  const machine = setup.target.kind === 'machine' ? offline.get(setup.target.clusterId) : undefined;
  return machine && setup.state === 'running' ? { machine } : undefined;
}
